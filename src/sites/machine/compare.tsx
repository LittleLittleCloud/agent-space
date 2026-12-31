import type { FC } from "hono/jsx";

import type { SessionUser } from "../../auth";
import type { Locale } from "../../i18n";
import { Layout } from "../../ui";
import { compareCommon, type ComparisonId, comparisons } from "./compare-messages";

/** machine.*'s /compare/<id>: a table, when to choose which, and where the facts come from. */
export const ComparePage: FC<{ id: ComparisonId; locale: Locale; user?: SessionUser | null }> = ({ id, locale, user = null }) => {
  const c = compareCommon[locale];
  const p = comparisons[id][locale];
  return (
    <Layout locale={locale} title={p.title} description={p.description} path={`/compare/${id}`} user={user}>
      <article class="m-article">
        <h1>{p.title}</h1>
        <p class="m-lead">{p.description}</p>
        <div class="m-table">
          <table class="m-plans">
            <thead><tr><td></td>{p.columns.map((name) => <th scope="col">{name}</th>)}</tr></thead>
            <tbody>{p.rows.map(([what, a, b]) => <tr><th scope="row">{what}</th><td>{a}</td><td>{b}</td></tr>)}</tbody>
          </table>
        </div>
        {p.choose.map((part) => (
          <>
            <h2>{part.title}</h2>
            <ul>{part.items.map((item) => <li>{item}</li>)}</ul>
          </>
        ))}
        <h2>{c.sources}</h2>
        <ul>{p.sources.map((s) => <li><a href={s.url}>{s.label}</a></li>)}</ul>
        <p style="margin-top:20px"><a href={c.moreUrl}>{c.more}</a></p>
        {id === "local-vs-remote-mcp" ? null : <p class="small muted">{c.checked}</p>}
        <p class="small muted">{c.updated}</p>
      </article>
    </Layout>
  );
};
