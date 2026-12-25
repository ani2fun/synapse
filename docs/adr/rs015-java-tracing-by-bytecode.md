# RS015 — Java is traced by weaving bytecode, not by rewriting source

**Status:** accepted · 2026-12-25

## Context

A visualisation is an ordinary sandbox run of the reader's program inside a harness that prints a
trace: one record per line about to run, with every frame and every reachable object. Python offers
this directly (`sys.settrace`). Java offers nothing of the kind to a program about itself.

The first Java harness inserted a snapshot call between the reader's statements and compiled the
result. Tracing a set of ordinary teaching programs through it showed what that costs:

- a statement after `while (true) { … return x; }` is unreachable, so the program did not compile;
- a snapshot inside a block lambda or an anonymous class captures locals that are not effectively
  final, so the program did not compile;
- loop headers are not statements, so the test that ends a loop was never a step;
- a variable declared without a value (`int best;`) was never tracked;
- the reader's classes had to be renamed so as not to clash with the harness's own, and a
  constructor, a `sealed` hierarchy or a second top-level class could be left with the old name;
- the snapshot named every local the rewriter believed to be in scope, and nested `for` headers
  were enough to make it wrong;
- a compile error quoted the rewritten source, with names the reader never wrote.

Seven of the 49 Java figures in the lessons produced no trace at all, all of them from the renaming
or the scope mistake.

Three constraints shape the alternatives. The sandbox has no network, not even loopback. A run is
one batch process with a fixed input and a time limit. Nothing may be added to the sandbox image
that the app does not already have, because the two ship separately.

## Decision

**The reader's source is compiled exactly as written, with debug information, and the hooks are
woven into the compiled classes.**

- `java.lang.classfile`, part of the JDK since 24, reads each class and adds a call at every line
  entry, method entry and method exit. Locals come from the class's own `LocalVariableTable`, in
  slot order. The woven classes run in a child class loader inside the same process.
- A hook between two instructions is always legal. It cannot be unreachable, it captures nothing,
  and it never appears in a compiler message.
- An exception handler placed last in each method's table reports the frame leaving on an
  exception, so the reader's own `catch` blocks always win.
- Collections, maps, boxed values and builders are read through their public methods. JDK fields are
  closed to reflection, and opening them would show a reader the insides of `HashMap` rather than
  the map. Other JDK objects are drawn as a name.
- The harness ends the program at the step limit and prints what it has. A shutdown hook does the
  same for `System.exit`.
- The trace has the shape the Python harness prints, so one decoder and both views serve either.

## Alternatives

- **JDI, the Java debugger interface.** What PythonTutor uses, and the most faithful. It attaches to
  the debugged program over a socket, and in the sandbox that fails with `transport error 202:
  connect failed: Network is unreachable`. Giving untrusted programs a loopback interface for the
  sake of a drawing is the wrong trade.
- **Repairing the source rewriter.** Each fault above has a special case, and each special case
  needs the flow and capture analysis `javac` already did. The faults come from the method.
- **ASM or another bytecode library.** The same approach with a dependency to ship into the sandbox
  image. The JDK there already has one.

## Consequences

- The sandbox must run JDK 24 or later. It runs 25; an older image fails to compile the harness.
- Tracing costs about 2.5 to 3.5 seconds of CPU, most of it two compilations. It fits the smallest
  budget any run gets.
- A step is a line, so `a = 1; b = 2;` on one line is one step. A loop written on one line is
  stepped once per pass.
- Only the main thread is traced. Work a program gives to other threads happens between two steps.
- `server/tests/java_tracer_it.rs` pins the behaviour against the real JDK in the sandbox, because
  nothing short of that can prove a woven class still verifies.
