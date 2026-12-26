//! Live Java-tracer IT, gated behind `GOJUDGE_IT` — needs `docker compose up -d go-judge`
//! (host :5150). Run:
//! `GOJUDGE_IT=1 EXECUTOR_URL=http://localhost:5150 cargo test --test java_tracer_it -- --test-threads=1`
//!
//! WHY THIS EXISTS. The harness compiles the reader's program as written and weaves its hooks
//! into the bytecode, so what a trace contains is decided by a real `javac` and a real JVM: which
//! lines the compiler marks, where a variable's scope begins, what a class does before its first
//! method runs. None of it can be read off the harness, and all of it fails quietly — a trace
//! with a step missing is still a trace.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod tracer;

use serde_json::{Value, json};
use synapse_server::execution::application::CodeRunner;
use synapse_server::execution::domain::{Language, Tier};
use synapse_server::execution::infrastructure::GoJudgeRunner;

const HARNESS: &str = include_str!("../../web/src/lib/islands/tracer/java-harness.java");

/// Runs `source` under the harness: what the program printed, and its trace.
async fn trace(runner: &GoJudgeRunner, source: &str, stdin: Option<&str>) -> (String, Value) {
    let result = runner
        .run(
            Language::Java,
            &tracer::wrap(HARNESS, source),
            stdin,
            Tier::Anonymous,
        )
        .await
        .unwrap();
    let (out, trace) = tracer::split(&result.stdout);
    (out.to_owned(), trace)
}

fn steps(trace: &Value) -> &Vec<Value> {
    trace["steps"].as_array().unwrap()
}

/// `(line, event)` of every step.
fn story(trace: &Value) -> Vec<(i64, &str)> {
    steps(trace)
        .iter()
        .map(|s| (s["line"].as_i64().unwrap(), s["event"].as_str().unwrap()))
        .collect()
}

/// The innermost frame of a step.
fn top(step: &Value) -> &Value {
    &step["frames"][0]
}

/// The heap object a named local of the last step points at.
fn object<'a>(trace: &'a Value, local: &str) -> &'a Value {
    let last = steps(trace).last().unwrap();
    let id = top(last)["locals"][local]["ref"]
        .as_str()
        .unwrap_or_else(|| panic!("`{local}` is not a reference in {}", top(last)));
    &last["heap"][id]
}

/// A caller and a callee that mutate ONE array: `arr` is a local in `main` and a parameter in
/// `flip`, and `Solution` adds a `this` that shifts the order the heap is walked in.
const TWO_POINTERS: &str = r"
public class Main {
    static class Solution {
        void flip(char[] arr) {
            int left = 0;
            int right = arr.length - 1;
            while (left < right) {
                char t = arr[left];
                arr[left] = arr[right];
                arr[right] = t;
                left++;
                right--;
            }
        }
    }

    public static void main(String[] args) {
        char[] arr = new char[] { 'a', 'b', 'c' };
        new Solution().flip(arr);
        System.out.println(arr[0]);
    }
}
";

/// The client compares heap ids BETWEEN steps, so an id that follows walk order rather than
/// identity reads as "rebound to an unrelated structure" and splits one run into phantom cases.
#[tokio::test]
async fn heap_ids_identify_objects_across_frames_not_walk_order() {
    let Some(runner) = tracer::gated() else { return };
    let (_, trace) = trace(&runner, TWO_POINTERS, None).await;
    let id_in = |fn_name: &str| {
        steps(&trace)
            .iter()
            .find(|s| top(s)["fn"] == fn_name && top(s)["locals"]["arr"]["ref"].is_string())
            .map_or_else(
                || panic!("no step with `arr` in `{fn_name}`"),
                |s| top(s)["locals"]["arr"]["ref"].clone(),
            )
    };
    assert_eq!(id_in("main"), id_in("flip"));
    assert_eq!(
        object(&trace, "arr"),
        &json!({"type": "array", "cls": "char[3]", "items": [{"ch": "c"}, {"ch": "b"}, {"ch": "a"}]})
    );
}

/// The loop header is a step each time it is tested, a lone `}` never is, and variables are
/// listed in the order they were declared, so a row does not move when an inner one appears.
#[tokio::test]
async fn a_loop_steps_on_its_header_and_never_on_a_closing_brace() {
    let Some(runner) = tracer::gated() else { return };
    let (_, trace) = trace(&runner, TWO_POINTERS, None).await;
    let inside: Vec<(i64, &str)> = steps(&trace)
        .iter()
        .filter(|s| top(s)["fn"] == "flip")
        .map(|s| (s["line"].as_i64().unwrap(), s["event"].as_str().unwrap()))
        .collect();
    assert_eq!(
        inside,
        [
            (4, "call"),
            (5, "line"),
            (6, "line"),
            (7, "line"),
            (8, "line"),
            (9, "line"),
            (10, "line"),
            (11, "line"),
            (12, "line"),
            (7, "line"),
            (7, "return"),
        ]
    );
    // The raw text, because parsing into a map may lose the order the wire had.
    let raw = runner
        .run(
            Language::Java,
            &tracer::wrap(HARNESS, TWO_POINTERS),
            None,
            Tier::Anonymous,
        )
        .await
        .unwrap()
        .stdout;
    assert!(raw.contains(r#""left":0,"right":2,"t":{"ch":"a"}}"#), "{raw}");
    // `main` was given no arguments, and its empty array is not shown.
    assert!(!raw.contains(r#""args""#));
}

/// Each step knows how much had been printed by then, in BYTES, so output arrives as the reader
/// steps: none at first, all of it once `main` returns.
#[tokio::test]
async fn every_step_records_how_far_the_output_had_got() {
    let Some(runner) = tracer::gated() else { return };
    let source = r#"public class Main {
    public static void main(String[] args) {
        System.out.println("π");
        System.out.println(1);
    }
}"#;
    let (out, trace) = trace(&runner, source, None).await;
    let offsets: Vec<i64> = steps(&trace).iter().map(|s| s["out"].as_i64().unwrap()).collect();
    assert_eq!(offsets, [0, 0, 3, 5]);
    assert_eq!(out, "π\n1\n\n");
    assert_eq!(trace["lang"], "java");
    assert_eq!(trace["truncated"], false);
    assert_eq!(trace["error"], Value::Null);
}

#[tokio::test]
async fn library_objects_show_what_they_hold() {
    let Some(runner) = tracer::gated() else { return };
    let source = r#"import java.util.*;
public class Main {
    enum Colour { RED, GREEN }
    static class Base { int id = 7; }
    static class Node extends Base { int val = 1; Node next; }
    public static void main(String[] args) {
        List<Integer> list = new ArrayList<>(List.of(3, 1));
        Map<String, List<Integer>> map = new HashMap<>(Map.of("a", list));
        Deque<Integer> deque = new ArrayDeque<>(list);
        Set<Integer> set = new TreeSet<>(list);
        StringBuilder text = new StringBuilder("ab").append('c');
        Colour colour = Colour.GREEN;
        Node node = new Node();
        int[][] grid = new int[2][3];
        Runnable run = () -> {};
        double none = Double.NaN;
        String half = "🎉".substring(0, 1);
    }
}"#;
    let (_, trace) = trace(&runner, source, None).await;
    let list = top(steps(&trace).last().unwrap())["locals"]["list"].clone();
    assert_eq!(
        object(&trace, "list"),
        &json!({"type": "list", "cls": "ArrayList", "items": [3, 1]})
    );
    assert_eq!(
        object(&trace, "map"),
        &json!({"type": "dict", "cls": "HashMap", "entries": [["a", list]]})
    );
    assert_eq!(
        object(&trace, "deque"),
        &json!({"type": "list", "cls": "ArrayDeque", "items": [3, 1]})
    );
    assert_eq!(
        object(&trace, "set"),
        &json!({"type": "set", "cls": "TreeSet", "items": [1, 3]})
    );
    assert_eq!(object(&trace, "text")["fields"], json!({"value": "abc"}));
    // An inherited field is a field of the object.
    assert_eq!(
        object(&trace, "node"),
        &json!({"type": "object", "cls": "Node", "fields": {"id": 7, "val": 1, "next": null}})
    );
    assert_eq!(object(&trace, "grid")["cls"], "int[2][]");
    assert_eq!(
        object(&trace, "run"),
        &json!({"type": "function", "sig": "lambda"})
    );
    let locals = &top(steps(&trace).last().unwrap())["locals"];
    assert_eq!(locals["colour"], json!({"word": "GREEN"}));
    assert_eq!(locals["none"], json!({"word": "NaN"}));
    // Half a surrogate pair is a legal Java char and would make the whole trace unreadable JSON.
    assert_eq!(locals["half"], "\u{fffd}");
}

/// Shapes a tracer that edits source text cannot compile: code after an endless loop, and a
/// lambda or an anonymous class beside a local that changes.
#[tokio::test]
async fn the_readers_source_is_compiled_as_written() {
    let Some(runner) = tracer::gated() else { return };
    let source = r"import java.util.*;
public class Main {
    static int find(int[] a, int k) {
        int i = 0;
        while (true) {
            if (a[i] == k) return i;
            i++;
        }
    }
    public static void main(String[] args) {
        int best;
        best = find(new int[] {4, 9}, 9);
        best++;
        Integer[] order = {1, 2};
        Arrays.sort(order, (a, b) -> {
            int gap = b - a;
            return gap;
        });
        Runnable say = new Runnable() {
            @Override
            public void run() {
                System.out.println(order[0]);
            }
        };
        say.run();
        for (int i = 0; i < 2; i++) best += i;
    }
}";
    let (out, trace) = trace(&runner, source, None).await;
    assert_eq!(out, "2\n\n");
    assert_eq!(trace["error"], Value::Null);
    let calls: Vec<(&str, i64)> = steps(&trace)
        .iter()
        .filter(|s| s["event"] == "call")
        .map(|s| (top(s)["fn"].as_str().unwrap(), s["line"].as_i64().unwrap()))
        .collect();
    // `run` sits on the line that names it, not on its annotation.
    assert_eq!(calls, [("main", 10), ("find", 3), ("lambda", 15), ("run", 21)]);
    // A variable appears once it has a value, and not before.
    let first_best = steps(&trace)
        .iter()
        .find(|s| top(s)["locals"].get("best").is_some())
        .unwrap();
    assert_eq!(
        (&first_best["line"], &top(first_best)["locals"]["best"]),
        (&json!(13), &json!(1))
    );
    // A frame hands back a value; `main` returns nothing and claims nothing.
    let returned: Vec<&Value> = steps(&trace)
        .iter()
        .filter_map(|s| top(s)["locals"].get("Return value"))
        .collect();
    assert_eq!(returned, [&json!(1), &json!(-1)]);
    // A loop on one line is a step for every pass, not one for the whole loop.
    let passes = story(&trace).iter().filter(|at| **at == (26, "line")).count();
    assert_eq!(passes, 3);
}

/// Reading a static field initialises its class. Peeking early would run the reader's
/// `static {}` before the program reaches it and print its line first.
#[tokio::test]
async fn static_fields_are_shown_without_initialising_anything_early() {
    let Some(runner) = tracer::gated() else { return };
    let source = r#"public class Main {
    static int count = 0;
    static class Later { static int seen = 5; static { System.out.println("later"); } }
    public static void main(String[] args) {
        System.out.println("main");
        count++;
        System.out.println(Later.seen);
    }
}"#;
    let (out, trace) = trace(&runner, source, None).await;
    assert_eq!(out, "main\nlater\n5\n\n");
    let statics: Vec<&Value> = steps(&trace).iter().map(|s| &s["statics"]).collect();
    assert_eq!(statics[0], &json!({"Main.count": 0}));
    assert_eq!(
        *statics.last().unwrap(),
        &json!({"Main.count": 1, "Later.seen": 5})
    );
}

#[tokio::test]
async fn a_crash_is_reported_and_leaves_no_phantom_returns() {
    let Some(runner) = tracer::gated() else { return };
    let source = r"public class Main {
    static int get(int[] a, int i) {
        return a[i];
    }
    public static void main(String[] args) {
        try {
            get(new int[1], 3);
        } catch (ArrayIndexOutOfBoundsException e) {
            get(new int[2], 5);
        }
    }
}";
    let (_, trace) = trace(&runner, source, None).await;
    assert_eq!(trace["error"]["type"], "ArrayIndexOutOfBoundsException");
    assert_eq!(trace["error"]["message"], "Index 5 out of bounds for length 2");
    assert_eq!(trace["error"]["line"], 3);
    assert_eq!(
        story(&trace),
        [
            (5, "call"),
            (7, "line"),
            (2, "call"),
            (3, "line"),
            (8, "line"),
            (9, "line"),
            (2, "call"),
            (3, "line"),
        ]
    );
}

#[tokio::test]
async fn a_compile_error_is_about_the_readers_own_source() {
    let Some(runner) = tracer::gated() else { return };
    let source = "public class Main {\n    public static void main(String[] args) {\n        int x = 1;\n        String s = x;\n    }\n}";
    let (_, trace) = trace(&runner, source, None).await;
    assert_eq!(
        trace["error"],
        json!({
            "type": "Compile error",
            "message": "incompatible types: int cannot be converted to String",
            "line": 4,
        })
    );
    assert!(steps(&trace).is_empty());
}

/// A Scanner with nothing left to read is a question, not a crash. The log places each line at
/// the step that read it, and the prompt is only the words of the question being asked now.
#[tokio::test]
async fn a_scanner_that_runs_dry_is_waiting_and_says_what_it_asked() {
    let Some(runner) = tracer::gated() else { return };
    let source = r#"import java.util.Scanner;
public class Main {
    public static void main(String[] args) {
        Scanner in = new Scanner(System.in);
        System.out.print("a? ");
        int a = in.nextInt();
        System.out.print("b? ");
        int b = in.nextInt();
        System.out.println(a + b);
    }
}"#;
    let (_, asked) = trace(&runner, source, Some("4\n")).await;
    assert_eq!(asked["waiting"], true);
    assert_eq!(asked["prompt"], "b? ");
    assert_eq!(asked["error"], Value::Null);
    assert_eq!(asked["inputs"], json!([{"v": "4", "at": 3}]));
    assert_eq!(steps(&asked).last().unwrap()["line"], 8);

    let (out, answered) = trace(&runner, source, Some("4\n5\n")).await;
    assert_eq!(answered["waiting"], false);
    assert_eq!(
        answered["inputs"],
        json!([{"v": "4", "at": 3}, {"v": "5", "at": 5}])
    );
    assert_eq!(out, "a? b? 9\n\n");
}

/// Two endings that never reach the end of `main`, and both keep the story so far.
#[tokio::test]
async fn an_endless_loop_and_an_early_exit_still_leave_a_trace() {
    let Some(runner) = tracer::gated() else { return };
    let endless =
        "public class Main { public static void main(String[] a) { int i = 0; while (true) i++; } }";
    let (_, trace_of_endless) = trace(&runner, endless, None).await;
    assert_eq!(steps(&trace_of_endless).len(), 600);
    assert_eq!(trace_of_endless["truncated"], true);

    let exits = "public class Main {\n    public static void main(String[] args) {\n        System.out.println(\"bye\");\n        System.exit(0);\n    }\n}";
    let (out, trace_of_exit) = trace(&runner, exits, None).await;
    assert_eq!(out, "bye\n\n");
    assert_eq!(story(&trace_of_exit), [(2, "call"), (3, "line"), (4, "line")]);
    assert_eq!(trace_of_exit["error"], Value::Null);
    assert_eq!(trace_of_exit["truncated"], false);
}

/// Constructor chains, inner classes, captured variables, pattern switches, a branch that joins
/// two of the reader's own types, and classes named like the harness's. Any one of them verifies
/// badly if a hook lands where the JVM does not allow it, and the program would not run at all.
#[tokio::test]
async fn woven_classes_of_every_shape_still_run() {
    let Some(runner) = tracer::gated() else { return };
    let source = r#"package demo;
import java.util.function.*;
public class Runner {
    sealed interface Shape permits Circle, Square {}
    record Circle(double r) implements Shape {}
    record Square(double s) implements Shape { Square { if (s < 0) throw new IllegalArgumentException(); } }
    static abstract class Animal { final String name; Animal(String n) { this(n, 4); } Animal(String n, int legs) { name = n + legs; } }
    static class Dog extends Animal { Dog() { super(new StringBuilder("re").append("x").toString()); } }
    static class Cat extends Animal { Cat() { super("tom", 3); } }
    static class Tracer { int frames = 1; }
    static class Heap { int x = 2; }
    class Inner { int twice() { return base * 2; } }
    int base = 21;
    static double area(Shape s) {
        return switch (s) {
            case Circle(double r) -> 3 * r * r;
            case Square q when q.s() > 100 -> -1;
            case Square q -> q.s() * q.s();
        };
    }
    static synchronized long mix(long a, double b, float c, byte d, short e, char f, boolean g) {
        long out = g ? a + (long) b : 0L;
        synchronized (Runner.class) { out += f; }
        try { if (out > 0) throw new IllegalStateException(); }
        catch (IllegalStateException | NullPointerException ex) { out++; }
        finally { out += 2; }
        return out;
    }
    public static void main(String[] args) {
        boolean dog = args.length == 0;
        Animal pet = dog ? new Dog() : new Cat();
        double area = area(new Circle(2)) + area(new Square(2));
        int inner = new Runner().new Inner().twice();
        int captured = 5;
        Function<Integer, Function<Integer, Integer>> add = a -> b -> a + b + captured;
        long mixed = mix(1L, 2.5, 1f, (byte) 1, (short) 2, 'c', true);
        int mine = new Tracer().frames + new Heap().x;
        System.out.println(pet.name + " " + area + " " + inner + " " + add.apply(1).apply(2) + " " + mixed + " " + mine);
    }
}"#;
    let (out, trace) = trace(&runner, source, None).await;
    assert_eq!(trace["error"], Value::Null);
    assert_eq!(out, "rex4 16.0 42 8 105 3\n\n");
}

/// `// viz: step over …` runs a method whole, everything it calls included, and names it by its
/// class: a method of another class that shares the name is somebody else's. One that throws is
/// stepped over too, and the frames below it stay in step.
#[tokio::test]
async fn a_method_named_to_step_over_runs_without_a_step() {
    let Some(runner) = tracer::gated() else { return };
    let source = "// viz: step over Main.parse, Main.fail
class Box {
    int parse() { return 7; }
}
class Main {
    static int parse(String s) {
        return digit(s) * 2;
    }
    static int digit(String s) { return Integer.parseInt(s); }
    static int fail() { throw new IllegalStateException(); }
    public static void main(String[] args) {
        int n = parse(\"4\");
        try { n += fail(); } catch (IllegalStateException e) { n++; }
        n += new Box().parse();
        System.out.println(n);
    }
}";
    let (out, trace) = trace(&runner, source, None).await;
    assert_eq!(out, "16\n\n");
    let names: Vec<&str> = steps(&trace)
        .iter()
        .map(|s| top(s)["fn"].as_str().unwrap())
        .collect();
    assert!(!names.contains(&"digit") && !names.contains(&"fail"), "{names:?}");
    let inside: Vec<i64> = story(&trace)
        .iter()
        .filter(|(line, _)| *line < 11)
        .map(|(line, _)| *line)
        .collect();
    assert!(
        inside.iter().all(|line| *line == 2 || *line == 3),
        "only Box's own lines are stepped: {inside:?}"
    );
    assert!(inside.contains(&3), "Box.parse is stepped");
    let last = steps(&trace).last().unwrap();
    assert_eq!(top(last)["fn"], "main");
    assert_eq!(top(last)["locals"]["n"], 16);
    assert_eq!(last["frames"].as_array().unwrap().len(), 1);
}
