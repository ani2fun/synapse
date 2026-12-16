/**
 * What a SQL program returned: one table per result, in the order the program printed them. The
 * code lab and every lesson workbench show the same thing. Classes live in runnable.css, the sheet
 * both pages load.
 */
import type { ShownResult, SqlSection, SqlTable } from "../../lib/execution/sqlTables";

/** Past this a table stops being something to read, and every row is a DOM row. */
export const MAX_ROWS = 500;

const count = (n: number) => n.toLocaleString("en-US");

function Table({ table, label }: { table: SqlTable; label: string }) {
  const { columns, rows, numeric } = table;
  const side = (at: number) => (numeric[at] ? "sql-result__num" : undefined);
  return (
    <figure class="sql-result">
      {/* Focusable, so a table wider than its pane scrolls from the keyboard too. */}
      <div class="sql-result__scroll" role="region" aria-label={label} tabIndex={0}>
        <table class="sql-result__table">
          <thead>
            <tr>
              {columns.map((column, at) => (
                <th scope="col" class={side(at)}>
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, MAX_ROWS).map((row) => (
              <tr>
                {row.map((cell, at) => (
                  <td class={side(at)}>{cell ?? <span class="sql-result__null">NULL</span>}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <figcaption class="sql-result__count">
        {rows.length > MAX_ROWS
          ? `First ${count(MAX_ROWS)} of ${count(rows.length)} rows`
          : `${count(rows.length)} ${rows.length === 1 ? "row" : "rows"}`}
      </figcaption>
    </figure>
  );
}

export function SqlResult({ result, sections }: { result: ShownResult; sections: readonly SqlSection[] }) {
  // The shell prints nothing at all for a SELECT that matched nothing, so silence is worth a word.
  if (sections.length === 0 && result.stderr.trim() === "") return <p class="runnable__empty">No rows returned.</p>;
  let tables = 0;
  return (
    <div data-sql-result>
      {sections.map((section) =>
        section.kind === "table" ? (
          <Table table={section} label={`Result ${(tables += 1)}`} />
        ) : (
          <pre class="runnable__stdout">{section.text}</pre>
        ),
      )}
      {result.cut && <p class="runnable__hint">The output was too long for the sandbox, so the last rows are missing.</p>}
    </div>
  );
}
