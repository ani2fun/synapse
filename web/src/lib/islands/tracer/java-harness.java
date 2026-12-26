// __SYNAPSE_TRACER__
// The Java step tracer. The client substitutes __SYNAPSE_USER_SOURCE_B64__ (the reader's program,
// base64), and the sandbox compiles and runs THIS file; the trace is printed between the
// __SYNAPSE_HEAP_BEGIN__ / __SYNAPSE_HEAP_END__ markers, after the program's own output.
//
// THE READER'S SOURCE IS COMPILED AS WRITTEN. Hooks are woven into the compiled classes, never
// into the text: a hook placed between two bytecode instructions is always legal, where a
// statement placed between two source statements may be unreachable, may capture a local a lambda
// must not capture, and puts words the reader never wrote into their compile errors. A debugger
// (JDI) would need a socket to the program it watches, and the sandbox has no network at all.
//
// What a step means is the contract the Python harness keeps too: a "line" step fires BEFORE its
// line runs, "call" sits on the declaration, and "return" stays on the line that ran last and
// carries what the frame hands back. Budgets keep a teaching-size run bounded: MAX_STEPS steps,
// MAX_OBJECTS objects a step, MAX_PAYLOAD characters of trace, WATCHDOG_MS of wall clock. Reaching
// one ends the program there, so an endless loop still has a story to step through.
//
// A `// viz: step over Main.parse, Main.show` line names methods that run whole, with everything
// they call, and leave no step: a problem's solution carries a driver that reads its arguments, and
// stepping through that spends the budget before the solution's first line.
import java.io.*;
import java.lang.classfile.*;
import java.lang.classfile.instruction.*;
import java.lang.constant.*;
import java.lang.reflect.*;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.*;

import javax.tools.*;

import com.sun.source.tree.*;
import com.sun.source.util.*;

public class Main {
    public static void main(String[] args) {
        Tracer.run();
    }

    /**
     * What the woven code calls. Public and nested in the one public class, because the reader's
     * classes live in a child loader — a different runtime package, which only public members
     * cross. Every hook ignores other threads: a trace is one thread's story.
     */
    public static final class SynHook {
        /** A method begins. {@code values} are its parameters. */
        public static void enter(int method, int site, Object[] values) {
            if (Tracer.ignoring()) return;
            Weave.Method m = Weave.methods.get(method);
            Statics.ready(m.owner());
            if (Tracer.stepsOver(m)) return;
            Tracer.push(m.name(), m.line(), Weave.sites.get(site), values);
        }

        /** The next line is about to run. */
        public static void line(int line, int site, Object[] values) {
            if (Tracer.ignoring() || Tracer.over > 0) return;
            Tracer.line(line, site, values);
        }

        /**
         * The top of a loop whose line has already been stepped: one written on a single line, or
         * a {@code for} header reached again after its update. Only the first is a new step, and
         * what tells them apart is that nothing else ran since this very point was last passed.
         */
        public static void loop(int line, int site, Object[] values) {
            if (Tracer.ignoring() || Tracer.over > 0) return;
            Tracer.loop(line, site, values);
        }

        public static void exit(Object result, int site, Object[] values) {
            if (Tracer.ignoring() || Tracer.leavesOver()) return;
            Tracer.exit(site, values, true, result);
        }

        public static void exitVoid(int site, Object[] values) {
            if (Tracer.ignoring() || Tracer.leavesOver()) return;
            Tracer.exit(site, values, false, null);
        }

        /** A frame left by an exception. No step: the reader wrote no return there. */
        public static void unwind() {
            if (Tracer.ignoring() || Tracer.leavesOver()) return;
            Tracer.frames.poll();
        }

        /** A class finished initialising itself, so its static fields can be read. */
        public static void ready(int owner) {
            Statics.ready(owner);
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// THE RUN
// ─────────────────────────────────────────────────────────────────────────────

final class Tracer {
    static final int MAX_STEPS = 600;
    static final int MAX_OBJECTS = 400;
    static final int MAX_PAYLOAD = 512 * 1024;
    static final int MAX_STRING = 80;
    static final int MAX_MESSAGE = 200;
    static final long WATCHDOG_MS = 5_000;
    /** How long a program's own threads may outlive its `main` before the trace is written. */
    static final long LINGER_MS = 2_000;

    static final String USER_SOURCE_B64 = "__SYNAPSE_USER_SOURCE_B64__";

    /** One live call: its name, the line it stands on, and its variables as last seen. */
    static final class Frame {
        final String fn;
        String[] names;
        Object[] values;
        int line;
        int site = -1;

        Frame(String fn, int line, String[] names, Object[] values) {
            this.fn = fn;
            this.line = line;
            this.names = names;
            this.values = values;
        }
    }

    /** Innermost first, which is the order a step lists them in. */
    static final Deque<Frame> frames = new ArrayDeque<>();
    /** Each step as finished JSON: the heap is mutable, so a step is written the moment it happens. */
    static final List<String> steps = Collections.synchronizedList(new ArrayList<>());
    static int payload = 0;
    static boolean truncated = false;
    static boolean waiting = false;
    static String prompt = "";
    static String error = null;

    static final Output output = new Output();
    static final Input input = new Input();
    private static Thread traced;
    /** Set while the tracer itself is working, so nothing it calls is mistaken for the program. */
    private static boolean busy = false;
    private static boolean flushed = false;

    /** The methods the source asked to step over, as {@code Class.method}. */
    private static final Set<String> stepOver = new HashSet<>();
    /** How many calls deep the program is inside one of them; 0 is ordinary stepping. */
    static int over = 0;

    static boolean ignoring() {
        return busy || Thread.currentThread() != traced;
    }

    /** Whether this call leaves no step: it is one to step over, or was made inside one. */
    static boolean stepsOver(Weave.Method method) {
        if (over == 0 && !stepOver.contains(Weave.owners.get(method.owner()) + "." + method.name())) return false;
        over++;
        return true;
    }

    /** The other end of {@link #stepsOver}: every such call is left once, by return or by exception. */
    static boolean leavesOver() {
        if (over == 0) return false;
        over--;
        return true;
    }

    static void run() {
        System.setOut(new PrintStream(output, true, StandardCharsets.UTF_8));
        System.setIn(input);
        Runtime.getRuntime().addShutdownHook(new Thread(Tracer::flush));
        try {
            String source = new String(Base64.getDecoder().decode(USER_SOURCE_B64), StandardCharsets.UTF_8);
            java.util.regex.Pattern.compile("(?m)^[ \\t]*//[ \\t]*viz: step over (.+)$").matcher(source).results()
                .flatMap(found -> Arrays.stream(found.group(1).split(",")))
                .forEach(name -> stepOver.add(name.trim()));
            Program program = Program.compile(source);
            java.lang.reflect.Method entry = program.entry();
            Object receiver = null;
            if (!Modifier.isStatic(entry.getModifiers())) {
                Constructor<?> constructor = entry.getDeclaringClass().getDeclaredConstructor();
                constructor.setAccessible(true);
                receiver = constructor.newInstance();
            }
            startWatchdog();
            traced = Thread.currentThread();
            Object[] arguments = entry.getParameterCount() == 0 ? new Object[0] : new Object[] {new String[0]};
            entry.invoke(receiver, arguments);
            traced = null;
            awaitOtherThreads();
        } catch (Refused refused) {
            fail(refused.kind, refused.getMessage(), refused.line);
        } catch (InvocationTargetException thrown) {
            traced = null;
            ended(thrown.getCause());
        } catch (Throwable thrown) {
            traced = null;
            ended(thrown);
        }
        finish();
    }

    /** The program is not going to run at all, and this is why. */
    static final class Refused extends Exception {
        final String kind;
        final int line;

        Refused(String kind, String message, int line) {
            super(message);
            this.kind = kind;
            this.line = line;
        }
    }

    static void fail(String kind, String message, int line) {
        String text = message == null ? "" : message;
        if (text.length() > MAX_MESSAGE) text = text.substring(0, MAX_MESSAGE) + "…";
        StringBuilder json = new StringBuilder("{\"type\":");
        Json.string(json, kind);
        json.append(",\"message\":");
        Json.string(json, text);
        error = json.append(",\"line\":").append(line).append('}').toString();
    }

    /**
     * The program died of {@code thrown}. A Scanner that ran out of input is not a crash but a
     * question: the program stopped exactly where it wanted a value, and the client can ask for it.
     */
    static void ended(Throwable thrown) {
        Throwable cause = thrown;
        while (cause instanceof ExceptionInInitializerError && cause.getCause() != null) cause = cause.getCause();
        StackTraceElement[] stack = cause.getStackTrace();
        if (cause.getClass() == NoSuchElementException.class && input.ended
            && Arrays.stream(stack).anyMatch(at -> at.getClassName().equals("java.util.Scanner"))) {
            waiting = true;
            prompt = output.unfinishedLine();
            return;
        }
        int line = Arrays.stream(stack)
            .filter(at -> Weave.isWoven(at.getClassName()) && at.getLineNumber() > 0)
            .mapToInt(StackTraceElement::getLineNumber)
            .findFirst()
            .orElse(0);
        fail(cause.getClass().getSimpleName(), cause.getMessage(), line);
    }

    // ── the steps ──

    static void push(String fn, int line, String[] names, Object[] values) {
        frames.push(new Frame(fn, line, names, values));
        record(line, "call", false, null);
    }

    static void line(int line, int site, Object[] values) {
        if (arrive(line, site, values)) record(line, "line", false, null);
    }

    static void loop(int line, int site, Object[] values) {
        Frame top = frames.peek();
        boolean again = top != null && top.site == site;
        if (arrive(line, site, values) && again) record(line, "line", false, null);
    }

    private static boolean arrive(int line, int site, Object[] values) {
        Frame top = frames.peek();
        if (top == null) return false;
        top.names = Weave.sites.get(site);
        top.values = values;
        top.line = line;
        top.site = site;
        return true;
    }

    static void exit(int site, Object[] values, boolean hasResult, Object result) {
        Frame top = frames.peek();
        if (top == null) return;
        top.names = Weave.sites.get(site);
        top.values = values;
        record(top.line, "return", hasResult, result);
        frames.poll();
    }

    private static void record(int line, String event, boolean hasResult, Object result) {
        busy = true;
        try {
            if (steps.size() >= MAX_STEPS) stopHere();
            Heap heap = new Heap();
            StringBuilder json = new StringBuilder(512);
            json.append("{\"line\":").append(line).append(",\"event\":\"").append(event).append("\",\"frames\":[");
            boolean running = true;
            for (Frame frame : frames) {
                if (!running) json.append(',');
                json.append("{\"fn\":");
                Json.string(json, frame.fn);
                json.append(",\"locals\":{");
                for (int i = 0; i < frame.names.length; i++) {
                    if (i > 0) json.append(',');
                    Json.string(json, frame.names[i]);
                    json.append(':');
                    heap.value(json, frame.values[i]);
                }
                // What the frame hands back, as a local no reader could have written (the space),
                // so an object returned draws its arrow like any other value.
                if (running && hasResult) {
                    if (frame.names.length > 0) json.append(',');
                    json.append("\"Return value\":");
                    heap.value(json, result);
                }
                json.append("}}");
                running = false;
            }
            json.append("],\"statics\":{");
            Statics.write(json, heap);
            json.append("},\"heap\":{");
            heap.write(json);
            json.append("},\"out\":").append(output.written).append('}');
            if (payload + json.length() > MAX_PAYLOAD && !steps.isEmpty()) stopHere();
            payload += json.length();
            steps.add(json.toString());
        } finally {
            busy = false;
        }
    }

    // ── the end ──

    /** A budget is spent. The program ends where its trace does, so the two never disagree. */
    private static void stopHere() {
        truncated = true;
        finish();
    }

    private static void finish() {
        flush();
        Runtime.getRuntime().halt(0);
    }

    /** Also the shutdown hook, which is how a program that calls `System.exit` keeps its trace. */
    static synchronized void flush() {
        if (flushed) return;
        flushed = true;
        StringBuilder json = new StringBuilder(payload + 256);
        json.append("\n__SYNAPSE_HEAP_BEGIN__{\"lang\":\"java\",\"steps\":[");
        json.append(String.join(",", List.copyOf(steps)));
        json.append("],\"truncated\":").append(truncated);
        json.append(",\"inputs\":[").append(String.join(",", input.served)).append(']');
        json.append(",\"waiting\":").append(waiting).append(",\"prompt\":");
        Json.string(json, prompt);
        json.append(",\"error\":").append(error).append("}__SYNAPSE_HEAP_END__\n");
        output.trace(json.toString());
    }

    /** Code that never reaches a hook — a deadlock, a long sleep — still gets its trace out. */
    private static void startWatchdog() {
        Thread watchdog = new Thread(() -> {
            try {
                Thread.sleep(WATCHDOG_MS);
            } catch (InterruptedException stopped) {
                return;
            }
            stopHere();
        });
        watchdog.setDaemon(true);
        watchdog.start();
    }

    private static void awaitOtherThreads() throws InterruptedException {
        long deadline = System.nanoTime() + LINGER_MS * 1_000_000;
        for (Thread thread : Thread.getAllStackTraces().keySet()) {
            if (thread == Thread.currentThread() || thread.isDaemon() || thread.getName().equals("DestroyJavaVM")) continue;
            long left = (deadline - System.nanoTime()) / 1_000_000;
            if (left > 0) thread.join(left);
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// STDIN AND STDOUT
// ─────────────────────────────────────────────────────────────────────────────

/** Stdout that COUNTS, in bytes: a step records how much had been printed when it ran. */
final class Output extends OutputStream {
    private final OutputStream real = new BufferedOutputStream(new FileOutputStream(FileDescriptor.out), 1 << 16);
    private final ByteArrayOutputStream lastLine = new ByteArrayOutputStream();
    int written = 0;

    @Override
    public synchronized void write(int b) throws IOException {
        written++;
        if (b == '\n') lastLine.reset();
        else lastLine.write(b);
        real.write(b);
    }

    @Override
    public synchronized void write(byte[] bytes, int from, int length) throws IOException {
        for (int i = from; i < from + length; i++) write(bytes[i]);
    }

    /** What the program printed without ending the line, which is how a Java program asks. */
    synchronized String unfinishedLine() {
        return lastLine.toString(StandardCharsets.UTF_8);
    }

    /** A line was read. In a terminal the reader's Enter would have ended the prompt's own line. */
    synchronized void answered() {
        lastLine.reset();
    }

    synchronized void trace(String json) {
        try {
            real.write(json.getBytes(StandardCharsets.UTF_8));
            real.flush();
        } catch (IOException closed) {
            // Nobody is reading; there is nothing left to tell them.
        }
    }
}

/**
 * Stdin that hands over ONE LINE per read and logs it. A Scanner fills its buffer from whatever a
 * read returns, so given everything it would take everything, and the log could not say which step
 * read which line. {@code available()} is 0 at a line's end for the same reason: a decoder keeps
 * reading for as long as more is available.
 */
final class Input extends InputStream {
    private final InputStream real = new BufferedInputStream(new FileInputStream(FileDescriptor.in));
    private byte[] line = new byte[0];
    private int at = 0;
    boolean ended = false;
    /** Each line served, as {@code {"v": text, "at": the step that read it}}. */
    final List<String> served = new ArrayList<>();

    private boolean fill() throws IOException {
        if (at < line.length) return true;
        ByteArrayOutputStream next = new ByteArrayOutputStream();
        for (int b = real.read(); b != -1; b = real.read()) {
            next.write(b);
            if (b == '\n') break;
        }
        if (next.size() == 0) {
            ended = true;
            return false;
        }
        line = next.toByteArray();
        at = 0;
        Tracer.output.answered();
        StringBuilder json = new StringBuilder("{\"v\":");
        Json.string(json, next.toString(StandardCharsets.UTF_8).replaceAll("\\r?\\n$", ""));
        served.add(json.append(",\"at\":").append(Math.max(Tracer.steps.size() - 1, 0)).append('}').toString());
        return true;
    }

    @Override
    public synchronized int read() throws IOException {
        return fill() ? line[at++] & 0xff : -1;
    }

    @Override
    public synchronized int read(byte[] into, int from, int length) throws IOException {
        if (length == 0) return 0;
        if (!fill()) return -1;
        int count = Math.min(length, line.length - at);
        System.arraycopy(line, at, into, from, count);
        at += count;
        return count;
    }

    @Override
    public synchronized int available() {
        return line.length - at;
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// THE HEAP
// ─────────────────────────────────────────────────────────────────────────────

/** Everything one step can reach, written breadth-first so a long linked list needs no depth cap. */
final class Heap {
    /**
     * Identity → id, for the WHOLE trace. Ids must be stable between steps: the client compares a
     * root's id across them to decide whether it rebound to an unrelated structure, which is a new
     * test case, and diffs them to mark what is new. Numbering each step by walk order changed an
     * array's id the moment a method with a `this` was entered, and split one run into three
     * phantom cases. The strong references are bounded by MAX_STEPS in a short-lived process, and
     * an id is never reused, which is the point.
     */
    private static final IdentityHashMap<Object, String> ids = new IdentityHashMap<>();

    private final Set<String> seen = new HashSet<>();
    private final Deque<Object> queue = new ArrayDeque<>();

    /** A value where it is held: itself when it is simple, a reference when it is an object. */
    void value(StringBuilder json, Object v) {
        switch (v) {
            case null -> json.append("null");
            case Boolean b -> json.append(b.booleanValue());
            case Character c -> tagged(json, "ch", c.toString());
            case String s -> Json.string(json, clip(s));
            case Double d when !Double.isFinite(d) -> tagged(json, "word", d.toString());
            case Float f when !Float.isFinite(f) -> tagged(json, "word", f.toString());
            case Byte _, Short _, Integer _, Long _, Float _, Double _ -> json.append(v);
            // A constant is known by its name, and a value type by what it prints as.
            case Enum<?> e -> tagged(json, "word", e.name());
            case Object o when isWord(o) -> tagged(json, "word", clip(o.toString()));
            default -> reference(json, v);
        }
    }

    private static void tagged(StringBuilder json, String tag, String text) {
        json.append("{\"").append(tag).append("\":");
        Json.string(json, text);
        json.append('}');
    }

    /** The JDK's own value types. Never a class the reader wrote, whose `toString` is their code. */
    private static boolean isWord(Object v) {
        if (Program.isReaders(v.getClass())) return false;
        return v instanceof Number || v instanceof Optional<?> || v instanceof UUID
            || v.getClass().getPackageName().equals("java.time");
    }

    private static String clip(String text) {
        return text.length() <= Tracer.MAX_STRING ? text : text.substring(0, Tracer.MAX_STRING) + "…";
    }

    private void reference(StringBuilder json, Object v) {
        String id = ids.computeIfAbsent(v, _ -> String.valueOf(ids.size() + 1));
        json.append("{\"ref\":\"").append(id).append("\"}");
        if (seen.size() < Tracer.MAX_OBJECTS && seen.add(id)) queue.add(v);
    }

    void write(StringBuilder json) {
        for (boolean first = true; !queue.isEmpty(); first = false) {
            Object v = queue.poll();
            if (!first) json.append(',');
            json.append('"').append(ids.get(v)).append("\":");
            int start = json.length();
            try {
                object(json, v);
            } catch (RuntimeException unreadable) {
                // A view over a list that has since changed refuses to be read. It is still there.
                json.setLength(start);
                fields(json, v, List.of());
            }
        }
    }

    private void object(StringBuilder json, Object v) {
        Class<?> cls = v.getClass();
        if (cls.isArray()) {
            int length = Array.getLength(v);
            items(json, "array", arrayName(cls, length), index -> Array.get(v, index), length);
        } else if (cls.isHidden()) {
            json.append("{\"type\":\"function\",\"sig\":\"lambda\"}");
        } else if (v instanceof Map<?, ?> map && isJdks(cls, "entrySet")) {
            entries(json, map);
        } else if (v instanceof Collection<?> collection && isJdks(cls, "iterator")) {
            // Through its public face: how an ArrayList keeps its elements is not the reader's.
            Object[] all = collection.stream().limit(Tracer.MAX_OBJECTS).toArray();
            items(json, v instanceof Set ? "set" : "list", publicName(cls), index -> all[index], all.length);
        } else if (v instanceof Map.Entry<?, ?> entry && !Program.isReaders(cls)) {
            json.append("{\"type\":\"object\",\"cls\":\"Map.Entry\",\"fields\":{\"key\":");
            value(json, entry.getKey());
            json.append(",\"value\":");
            value(json, entry.getValue());
            json.append("}}");
        } else if (v instanceof StringBuilder || v instanceof StringBuffer) {
            json.append("{\"type\":\"object\",\"cls\":\"").append(cls.getSimpleName()).append("\",\"fields\":{\"value\":");
            Json.string(json, clip(v.toString()));
            json.append("}}");
        } else {
            fields(json, v, instanceFields(cls));
        }
    }

    /** Whether {@code method} is the JDK's, so reading through it runs none of the reader's code. */
    private static boolean isJdks(Class<?> cls, String method) {
        try {
            return !Program.isReaders(cls.getMethod(method).getDeclaringClass());
        } catch (NoSuchMethodException absent) {
            return false;
        }
    }

    private void items(StringBuilder json, String type, String name, java.util.function.IntFunction<Object> at, int length) {
        json.append("{\"type\":\"").append(type).append("\",\"cls\":");
        Json.string(json, name);
        json.append(",\"items\":[");
        for (int i = 0; i < Math.min(length, Tracer.MAX_OBJECTS); i++) {
            if (i > 0) json.append(',');
            value(json, at.apply(i));
        }
        json.append("]}");
    }

    private void entries(StringBuilder json, Map<?, ?> map) {
        json.append("{\"type\":\"dict\",\"cls\":");
        Json.string(json, publicName(map.getClass()));
        json.append(",\"entries\":[");
        int written = 0;
        for (Map.Entry<?, ?> entry : map.entrySet()) {
            if (written == Tracer.MAX_OBJECTS) break;
            json.append(written++ == 0 ? "[" : ",[");
            value(json, entry.getKey());
            json.append(',');
            value(json, entry.getValue());
            json.append(']');
        }
        json.append("]}");
    }

    private void fields(StringBuilder json, Object v, List<Field> fields) {
        json.append("{\"type\":\"object\",\"cls\":");
        Json.string(json, publicName(v.getClass()));
        json.append(",\"fields\":{");
        boolean first = true;
        for (Field field : fields) {
            Object held;
            try {
                field.setAccessible(true);
                held = field.get(v);
            } catch (ReflectiveOperationException | RuntimeException closed) {
                continue;
            }
            if (!first) json.append(',');
            first = false;
            Json.string(json, field.getName());
            json.append(':');
            value(json, held);
        }
        json.append("}}");
    }

    /** The fields the reader declared, inherited ones first. A library object keeps its own. */
    private static List<Field> instanceFields(Class<?> cls) {
        List<Field> found = new ArrayList<>();
        for (Class<?> c = cls; c != null && Program.isReaders(c); c = c.getSuperclass()) {
            List<Field> own = Arrays.stream(c.getDeclaredFields())
                .filter(f -> !f.isSynthetic() && !Modifier.isStatic(f.getModifiers()))
                .toList();
            found.addAll(0, own);
        }
        return found;
    }

    /** {@code int[7]}, {@code int[3][]}: the length is what the reader is about to index by. */
    private static String arrayName(Class<?> cls, int length) {
        String element = cls.getComponentType().getSimpleName();
        int dims = element.indexOf('[');
        return dims < 0
            ? element + "[" + length + "]"
            : element.substring(0, dims) + "[" + length + "]" + element.substring(dims);
    }

    /** The name the reader knows a class by: a private one inside the JDK reads as its interface. */
    static String publicName(Class<?> cls) {
        if (Program.isReaders(cls)) {
            if (!cls.isAnonymousClass()) return cls.getSimpleName();
            Class<?>[] faces = cls.getInterfaces();
            return "anonymous " + (faces.length > 0 ? faces[0] : cls.getSuperclass()).getSimpleName();
        }
        boolean open = true;
        for (Class<?> c = cls; c != null; c = c.getEnclosingClass()) open &= Modifier.isPublic(c.getModifiers());
        if (open) return cls.getSimpleName();
        for (Class<?> face : List.of(List.class, Set.class, Map.class, Deque.class, Queue.class, Collection.class, Iterator.class)) {
            if (face.isAssignableFrom(cls)) return face.getSimpleName();
        }
        return cls.getSimpleName();
    }
}

/**
 * The static fields of the reader's classes. Reading one INITIALISES its class, which would run a
 * `static {}` block before the program reaches it, so a class is read only once it has initialised
 * itself — or from the start, when it has nothing to run.
 */
final class Statics {
    private static final Set<Integer> known = new HashSet<>();
    private static final List<Field> fields = new ArrayList<>();

    static void ready(int owner) {
        if (!known.add(owner)) return;
        try {
            Class<?> cls = Class.forName(Weave.owners.get(owner), false, Program.loader);
            for (Field field : cls.getDeclaredFields()) {
                if (!Modifier.isStatic(field.getModifiers()) || field.isSynthetic() || field.isEnumConstant()) continue;
                field.setAccessible(true);
                fields.add(field);
            }
        } catch (ReflectiveOperationException | LinkageError unreadable) {
            // Its fields stay out of the picture; the program is unaffected.
        }
    }

    static void write(StringBuilder json, Heap heap) {
        boolean first = true;
        for (Field field : fields) {
            Object held;
            try {
                held = field.get(null);
            } catch (ReflectiveOperationException | LinkageError unreadable) {
                continue;
            }
            if (!first) json.append(',');
            first = false;
            Json.string(json, field.getDeclaringClass().getSimpleName() + "." + field.getName());
            json.append(':');
            heap.value(json, held);
        }
    }
}

final class Json {
    static void string(StringBuilder json, String text) {
        json.append('"');
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            switch (c) {
                case '"' -> json.append("\\\"");
                case '\\' -> json.append("\\\\");
                case '\n' -> json.append("\\n");
                case '\r' -> json.append("\\r");
                case '\t' -> json.append("\\t");
                default -> {
                    boolean paired = Character.isHighSurrogate(c)
                        ? i + 1 < text.length() && Character.isLowSurrogate(text.charAt(i + 1))
                        : i > 0 && Character.isHighSurrogate(text.charAt(i - 1));
                    // Half of a surrogate pair is a legal Java char and not legal UTF-8.
                    if (Character.isSurrogate(c) && !paired) json.append('\ufffd');
                    else if (c < 0x20) json.append(String.format("\\u%04x", (int) c));
                    else json.append(c);
                }
            }
        }
        json.append('"');
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// THE READER'S PROGRAM, COMPILED AND LOADED
// ─────────────────────────────────────────────────────────────────────────────

final class Program {
    static Loader loader;

    /** Where a method or a lambda sits in the source, which its bytecode does not record. */
    record Declaration(String name, int from, int to, int line, int close) {}

    /** The reader's own classes first, so none of theirs can be mistaken for one of these. */
    static final class Loader extends ClassLoader {
        private final Map<String, byte[]> classes;

        Loader(Map<String, byte[]> classes) {
            super(Program.class.getClassLoader());
            this.classes = classes;
        }

        @Override
        protected Class<?> loadClass(String name, boolean resolve) throws ClassNotFoundException {
            synchronized (getClassLoadingLock(name)) {
                byte[] bytes = classes.get(name);
                if (bytes == null) return super.loadClass(name, resolve);
                Class<?> loaded = findLoadedClass(name);
                return loaded != null ? loaded : defineClass(name, bytes, 0, bytes.length);
            }
        }
    }

    static boolean isReaders(Class<?> cls) {
        return cls.getClassLoader() == loader;
    }

    /** Lines holding a `}` and nothing that runs. The bytecode marks some; none of them is a step. */
    static final Set<Integer> braces = new HashSet<>();

    static Program compile(String source) throws Exception {
        JavaCompiler compiler = ToolProvider.getSystemJavaCompiler();
        DiagnosticCollector<JavaFileObject> problems = new DiagnosticCollector<>();
        Compiled compiled = new Compiled(compiler.getStandardFileManager(problems, Locale.ENGLISH, StandardCharsets.UTF_8));
        // An empty class path: the reader's program sees the JDK and itself, never this harness.
        JavacTask task = (JavacTask) compiler.getTask(null, compiled, problems,
            List.of("-g", "-proc:none", "-classpath", ""), null, List.of(new Source(source)));
        CompilationUnitTree unit = task.parse().iterator().next();
        refuseErrors(problems);
        List<Declaration> declarations = declarations(unit, Trees.instance(task).getSourcePositions());
        task.analyze();
        refuseErrors(problems);
        task.generate();
        refuseErrors(problems);
        loader = new Loader(Weave.all(compiled.classes(), declarations));
        Thread.currentThread().setContextClassLoader(loader);
        Weave.classesWithNothingToRun().forEach(Statics::ready);
        return new Program();
    }

    private static void refuseErrors(DiagnosticCollector<JavaFileObject> problems) throws Tracer.Refused {
        for (Diagnostic<? extends JavaFileObject> problem : problems.getDiagnostics()) {
            if (problem.getKind() != Diagnostic.Kind.ERROR) continue;
            // One line, and `String` where the reader wrote `String` rather than its full name.
            String message = problem.getMessage(Locale.ENGLISH).strip()
                .replaceAll("\\s*\\n\\s*", ", ")
                .replaceAll(" {2,}", " ")
                .replaceAll("\\bjava(?:\\.[a-z]\\w*)+\\.(?=[A-Z])", "");
            throw new Tracer.Refused("Compile error", message, (int) Math.max(problem.getLineNumber(), 0));
        }
    }

    /** `Main` when it has a `main`, else the first class that does; the classic form wins. */
    java.lang.reflect.Method entry() throws Exception {
        List<Class<?>> classes = new ArrayList<>();
        for (String name : Weave.owners) classes.add(Class.forName(name, false, loader));
        classes.sort(Comparator.comparing(c -> !c.getName().equals("Main")));
        for (boolean classic : new boolean[] {true, false}) {
            for (Class<?> cls : classes) {
                for (Class<?>[] parameters : new Class<?>[][] {{String[].class}, {}}) {
                    try {
                        java.lang.reflect.Method main = cls.getDeclaredMethod("main", parameters);
                        if (classic && !(Modifier.isStatic(main.getModifiers()) && parameters.length == 1)) continue;
                        main.setAccessible(true);
                        return main;
                    } catch (NoSuchMethodException absent) {
                        // Try the next shape.
                    }
                }
            }
        }
        throw new Tracer.Refused("Nothing to run", "add a `main` method that calls your code", 0);
    }

    private static List<Declaration> declarations(CompilationUnitTree unit, SourcePositions positions) {
        List<Declaration> found = new ArrayList<>();
        Set<Integer> code = new HashSet<>();
        LineMap lines = unit.getLineMap();
        new TreeScanner<Void, Void>() {
            @Override
            public Void scan(Tree tree, Void unused) {
                if (tree instanceof BlockTree) {
                    braces.add((int) lines.getLineNumber(positions.getEndPosition(unit, tree) - 1));
                } else if (tree instanceof StatementTree || tree instanceof ExpressionTree) {
                    long at = positions.getStartPosition(unit, tree);
                    if (at >= 0) code.add((int) lines.getLineNumber(at));
                }
                return super.scan(tree, unused);
            }

            @Override
            public Void visitMethod(MethodTree method, Void unused) {
                if (method.getBody() != null) {
                    // The line that names it: an annotation above a method is not where it starts.
                    Tree named = method.getReturnType();
                    long at = named != null ? positions.getStartPosition(unit, named)
                        : Math.max(positions.getEndPosition(unit, method.getModifiers()), positions.getStartPosition(unit, method));
                    add(method.getName().toString(), method, at);
                }
                return super.visitMethod(method, unused);
            }

            @Override
            public Void visitLambdaExpression(LambdaExpressionTree lambda, Void unused) {
                add("lambda", lambda, positions.getStartPosition(unit, lambda));
                return super.visitLambdaExpression(lambda, unused);
            }

            private void add(String name, Tree tree, long at) {
                int from = (int) lines.getLineNumber(positions.getStartPosition(unit, tree));
                int to = (int) lines.getLineNumber(positions.getEndPosition(unit, tree) - 1);
                found.add(new Declaration(name, from, to, (int) lines.getLineNumber(at), to));
            }
        }.scan(unit, null);
        braces.removeAll(code);
        return found;
    }

    private static final class Source extends SimpleJavaFileObject {
        private final String text;

        Source(String text) {
            super(URI.create("string:///Main.java"), Kind.SOURCE);
            this.text = text;
        }

        @Override
        public CharSequence getCharContent(boolean ignoreEncodingErrors) {
            return text;
        }

        /** A public class of any name may live here: the reader has one editor, not one file each. */
        @Override
        public boolean isNameCompatible(String simpleName, Kind kind) {
            return true;
        }
    }

    private static final class Compiled extends ForwardingJavaFileManager<StandardJavaFileManager> {
        private final Map<String, ByteArrayOutputStream> outputs = new LinkedHashMap<>();

        Compiled(StandardJavaFileManager standard) {
            super(standard);
        }

        @Override
        public JavaFileObject getJavaFileForOutput(Location location, String name, JavaFileObject.Kind kind, FileObject sibling) {
            return new SimpleJavaFileObject(URI.create("mem:///" + name.replace('.', '/') + ".class"), kind) {
                @Override
                public OutputStream openOutputStream() {
                    ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                    outputs.put(name, bytes);
                    return bytes;
                }
            };
        }

        Map<String, byte[]> classes() {
            Map<String, byte[]> classes = new LinkedHashMap<>();
            outputs.forEach((name, bytes) -> classes.put(name, bytes.toByteArray()));
            return classes;
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// THE WEAVING
// ─────────────────────────────────────────────────────────────────────────────

/** One method's code, copied through with hooks between its instructions. */
final class Weave implements CodeTransform {
    record Method(int owner, String name, int line, int close) {}

    /** What the hooks refer to by number: methods, the variable names in scope at a hook, classes. */
    static final List<Method> methods = new ArrayList<>();
    static final List<String[]> sites = new ArrayList<>();
    static final List<String> owners = new ArrayList<>();
    private static final Set<Integer> initialisers = new HashSet<>();
    private static final Map<String, String> parents = new HashMap<>();

    private static final ClassDesc HOOK = ClassDesc.of("Main$SynHook");
    private static final ClassDesc OBJECT = ConstantDescs.CD_Object;
    private static final MethodTypeDesc AT_LINE = MethodTypeDesc.ofDescriptor("(II[Ljava/lang/Object;)V");
    private static final MethodTypeDesc AT_EXIT = MethodTypeDesc.ofDescriptor("(Ljava/lang/Object;I[Ljava/lang/Object;)V");
    private static final MethodTypeDesc AT_VOID_EXIT = MethodTypeDesc.ofDescriptor("(I[Ljava/lang/Object;)V");
    private static final MethodTypeDesc AT_CLASS = MethodTypeDesc.ofDescriptor("(I)V");
    private static final MethodTypeDesc AT_UNWIND = MethodTypeDesc.ofDescriptor("()V");

    static boolean isWoven(String className) {
        return owners.contains(className);
    }

    static Map<String, byte[]> all(Map<String, byte[]> classes, List<Program.Declaration> declarations) {
        // Checking the rewritten code needs the reader's own type hierarchy, which no loader has yet.
        ClassHierarchyResolver hierarchy = ClassHierarchyResolver
            .ofResourceParsing((ClassDesc type) -> {
                String descriptor = type.descriptorString();
                byte[] bytes = classes.get(descriptor.substring(1, descriptor.length() - 1).replace('/', '.'));
                return bytes == null ? null : new ByteArrayInputStream(bytes);
            })
            .orElse(ClassHierarchyResolver.defaultResolver());
        ClassFile files = ClassFile.of(ClassFile.ClassHierarchyResolverOption.of(hierarchy));
        Map<String, byte[]> woven = new HashMap<>();
        classes.forEach((name, bytes) -> {
            owners.add(name);
            woven.put(name, one(files, files.parse(bytes), owners.size() - 1, declarations, bytes));
        });
        return woven;
    }

    private static byte[] one(ClassFile files, ClassModel model, int owner, List<Program.Declaration> declarations, byte[] original) {
        model.superclass().ifPresent(parent -> parents.put(owners.get(owner), parent.asInternalName().replace('/', '.')));
        try {
            return files.transformClass(model, (builder, element) -> {
                if (!(element instanceof MethodModel method) || method.code().isEmpty()) {
                    builder.with(element);
                    return;
                }
                CodeTransform transform = transformFor(method, owner, declarations);
                if (transform == null) builder.with(element);
                else builder.transformMethod(method, MethodTransform.transformingCode(transform));
            });
        } catch (IllegalArgumentException tooLarge) {
            // A method the hooks would push past the JVM's 64 KB limit. It runs, unstepped.
            return original;
        }
    }

    private static CodeTransform transformFor(MethodModel method, int owner, List<Program.Declaration> declarations) {
        String name = method.methodName().stringValue();
        if (name.equals("<clinit>")) {
            initialisers.add(owner);
            return (code, element) -> {
                if (element instanceof ReturnInstruction) code.loadConstant(owner).invokestatic(HOOK, "ready", AT_CLASS);
                code.with(element);
            };
        }
        boolean lambda = name.startsWith("lambda$");
        // Compiler-made members — bridges, a record's accessors, a constructor nobody wrote — have no
        // place in the source to point at.
        Program.Declaration at = declarationOf(method, lambda ? "lambda" : name, declarations);
        return at == null ? null : new Weave(method, owner, at);
    }

    /** The innermost declaration of that name holding one of the method's lines. */
    private static Program.Declaration declarationOf(MethodModel method, String name, List<Program.Declaration> declarations) {
        for (CodeElement element : method.code().orElseThrow()) {
            if (!(element instanceof LineNumber at)) continue;
            Optional<Program.Declaration> found = declarations.stream()
                .filter(d -> d.name().equals(name) && d.from() <= at.line() && at.line() <= d.to())
                .min(Comparator.comparingInt(d -> d.to() - d.from()));
            if (found.isPresent()) return found.get();
        }
        return null;
    }

    /** Classes whose static fields can be read from the start: neither they nor a parent has any code to run. */
    static List<Integer> classesWithNothingToRun() {
        List<Integer> quiet = new ArrayList<>();
        for (int owner = 0; owner < owners.size(); owner++) {
            boolean runs = false;
            for (String c = owners.get(owner); owners.contains(c); c = parents.getOrDefault(c, "")) {
                runs |= initialisers.contains(owners.indexOf(c));
            }
            if (!runs) quiet.add(owner);
        }
        return quiet;
    }

    // ── one method ──

    private final int index;
    private final TypeKind returns;
    private final ClassDesc returnType;
    private final int close;
    private final List<LocalVariable> variables = new ArrayList<>();
    /** Loop tops that no line number marks, because their line was already the current one. */
    private final Set<Label> loops = new HashSet<>();
    /** The variables in scope here, by slot — which is the order the reader declared them in. */
    private final TreeMap<Integer, LocalVariable> live = new TreeMap<>();
    private final List<LocalVariable> parameters = new ArrayList<>();
    /**
     * `main`'s own parameter, by name. A run is given no arguments, so it is an empty array on every
     * canvas — and, declared first, the one a search for "the array" would find.
     */
    private String unshown = null;
    /** False inside a constructor until `super(…)` has run: before it, `this` may not be touched. */
    private boolean ready;
    private int unfinishedNews = 0;
    private int line = -1;
    private int pending = -1;
    private boolean pendingLoop = false;
    private Label start;

    private Weave(MethodModel method, int owner, Program.Declaration at) {
        methods.add(new Method(owner, at.name(), at.line(), at.close()));
        index = methods.size() - 1;
        returnType = method.methodTypeSymbol().returnType();
        returns = TypeKind.from(returnType);
        close = at.close();
        ready = !method.methodName().equalsString("<init>");
        survey(method.code().orElseThrow());
        boolean entry = method.methodName().equalsString("main") && method.methodType().equalsString("([Ljava/lang/String;)V");
        if (entry && !parameters.isEmpty()) unshown = parameters.getLast().name().stringValue();
    }

    /** What has to be known before the first instruction: the parameters, and where loops begin. */
    private void survey(CodeModel code) {
        Map<Label, Integer> labels = new HashMap<>();
        List<CodeElement> elements = code.elementList();
        Set<Label> marked = new HashSet<>();
        boolean running = false;
        List<Label> open = new ArrayList<>();
        for (int i = 0; i < elements.size(); i++) {
            switch (elements.get(i)) {
                case LocalVariable variable -> variables.add(variable);
                case LabelTarget target -> {
                    labels.put(target.label(), i);
                    open.add(target.label());
                }
                case LineNumber _ -> {
                    marked.addAll(open);
                    open.clear();
                }
                case Instruction instruction -> {
                    if (!running) {
                        running = true;
                        for (LocalVariable variable : variables) {
                            if (labels.containsKey(variable.startScope())) parameters.add(variable);
                        }
                        parameters.sort(Comparator.comparingInt(LocalVariable::slot));
                    }
                    open.clear();
                    if (instruction instanceof BranchInstruction branch && labels.containsKey(branch.target())) loops.add(branch.target());
                }
                default -> { }
            }
        }
        loops.removeAll(marked);
    }

    @Override
    public void atStart(CodeBuilder code) {
        if (ready) open(code);
    }

    private void open(CodeBuilder code) {
        code.loadConstant(index);
        values(code, parameters);
        code.invokestatic(HOOK, "enter", AT_LINE);
        start = code.newBoundLabel();
    }

    @Override
    public void accept(CodeBuilder code, CodeElement element) {
        switch (element) {
            case LabelTarget target -> {
                for (LocalVariable variable : variables) {
                    if (variable.endScope().equals(target.label())) live.remove(variable.slot(), variable);
                }
                for (LocalVariable variable : variables) {
                    if (variable.startScope().equals(target.label())) live.put(variable.slot(), variable);
                }
                if (loops.contains(target.label()) && pending < 0 && line > 0) {
                    pending = line;
                    pendingLoop = true;
                }
                code.with(element);
            }
            case LineNumber number -> {
                line = number.line();
                pending = Program.braces.contains(line) ? -1 : line;
                pendingLoop = false;
                code.with(element);
            }
            case ReturnInstruction _ when ready -> {
                // The closing brace has a line of its own in the bytecode. It is not one that runs.
                if (returns == TypeKind.VOID && pending == close) pending = -1;
                stepHere(code);
                if (returns == TypeKind.VOID) {
                    values(code, live.values());
                    code.invokestatic(HOOK, "exitVoid", AT_VOID_EXIT);
                } else {
                    if (returns.slotSize() == 2) code.dup2();
                    else code.dup();
                    box(code, returnType);
                    values(code, live.values());
                    code.invokestatic(HOOK, "exit", AT_EXIT);
                }
                code.with(element);
            }
            case Instruction instruction -> {
                stepHere(code);
                code.with(element);
                if (!ready && isSuperCall(instruction)) {
                    ready = true;
                    open(code);
                }
            }
            default -> code.with(element);
        }
    }

    /** `super(new Foo())` constructs a Foo first, so the call that counts is the unmatched one. */
    private boolean isSuperCall(Instruction instruction) {
        if (instruction instanceof NewObjectInstruction) unfinishedNews++;
        if (!(instruction instanceof InvokeInstruction call) || !call.name().equalsString("<init>")) return false;
        return unfinishedNews-- == 0;
    }

    private void stepHere(CodeBuilder code) {
        if (pending < 0 || !ready) return;
        code.loadConstant(pending);
        values(code, live.values());
        code.invokestatic(HOOK, pendingLoop ? "loop" : "line", AT_LINE);
        pending = -1;
        pendingLoop = false;
    }

    /** Pushes a site number and the values in scope there, boxed. */
    private void values(CodeBuilder code, Collection<LocalVariable> scope) {
        List<LocalVariable> shown = scope.stream()
            .filter(v -> !v.name().stringValue().contains("$") && !v.name().equalsString(Objects.requireNonNullElse(unshown, "")))
            .toList();
        sites.add(shown.stream().map(v -> v.name().stringValue()).toArray(String[]::new));
        code.loadConstant(sites.size() - 1).loadConstant(shown.size()).anewarray(OBJECT);
        for (int i = 0; i < shown.size(); i++) {
            LocalVariable variable = shown.get(i);
            code.dup().loadConstant(i).loadLocal(TypeKind.from(variable.typeSymbol()), variable.slot());
            box(code, variable.typeSymbol());
            code.aastore();
        }
    }

    private static void box(CodeBuilder code, ClassDesc type) {
        if (!type.isPrimitive()) return;
        ClassDesc boxed = switch (type.descriptorString()) {
            case "Z" -> ConstantDescs.CD_Boolean;
            case "B" -> ConstantDescs.CD_Byte;
            case "C" -> ConstantDescs.CD_Character;
            case "S" -> ConstantDescs.CD_Short;
            case "J" -> ConstantDescs.CD_Long;
            case "F" -> ConstantDescs.CD_Float;
            case "D" -> ConstantDescs.CD_Double;
            default -> ConstantDescs.CD_Integer;
        };
        code.invokestatic(boxed, "valueOf", MethodTypeDesc.of(boxed, type));
    }

    /** The whole body, last in the exception table so the reader's own handlers are tried first. */
    @Override
    public void atEnd(CodeBuilder code) {
        if (start == null) return;
        Label end = code.newBoundLabel();
        Label handler = code.newBoundLabel();
        code.invokestatic(HOOK, "unwind", AT_UNWIND).athrow();
        code.exceptionCatchAll(start, end, handler);
    }
}
