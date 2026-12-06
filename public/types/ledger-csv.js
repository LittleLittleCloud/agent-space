// CSV statements (WeChat Pay, Alipay, or a simple sheet) → import_transactions rows. No DOM: also used by tests.

/** Minimal RFC 4180 CSV: quoted fields, doubled quotes, CRLF. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (field += '"'), i++;
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") row.push(field), (field = "");
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field || row.length) row.push(field), rows.push(row);
  return rows.map((r) => r.map((v) => v.trim()));
}

/** Exports from WeChat Pay, Alipay, or a simple CSV with date, amount, payee[, category, note]. */
export function toImportRows(text, { funding, expenseCategory, incomeCategory }, messages = { noHeader: "No header row found." }) {
  const rows = parseCsv(text.replace(/^﻿/, ""));
  const headerAt = rows.findIndex((r) => r.includes("交易时间") || r.map((v) => v.toLowerCase()).includes("date"));
  if (headerAt < 0) throw new Error(messages.noHeader);
  const header = rows[headerAt].map((h) => h.replace(/\s/g, ""));
  const col = (...names) => header.findIndex((h) => names.some((n) => h === n || h.startsWith(n)));
  const source = header.includes("交易单号") ? "wechat" : header.includes("交易订单号") ? "alipay" : "csv";
  const c = {
    time: col("交易时间", "date"),
    dir: col("收/支", "type"),
    amount: col("金额(元)", "金额", "amount"),
    payee: col("交易对方", "payee"),
    item: col("商品说明", "商品", "description"),
    id: col("交易单号", "交易订单号", "id"),
    status: col("当前状态", "交易状态"),
    category: col("category"),
    note: col("备注", "note"),
  };
  const out = [];
  for (const r of rows.slice(headerAt + 1)) {
    if (r.length < header.length / 2 || !r[c.time]) continue;
    const status = c.status >= 0 ? r[c.status] : "";
    if (/关闭|失败|已全额退款/.test(status)) continue;
    const dir = c.dir >= 0 ? r[c.dir] : "";
    let amount = String(r[c.amount] ?? "").replace(/[¥￥,\s]/g, "");
    if (!/^-?\d+(\.\d+)?$/.test(amount)) continue;
    let kind = "expense";
    if (/收入|income/i.test(dir)) kind = "income";
    else if (/支出|expense/i.test(dir)) kind = "expense";
    else if (source === "csv" && amount.startsWith("-")) kind = "expense";
    else if (source === "csv" && !dir) kind = Number.parseFloat(amount) < 0 ? "expense" : "income";
    else continue; // "/" or 不计收支: transfers inside the wallet, not spending
    amount = amount.replace(/^-/, "");
    if (Number.parseFloat(amount) === 0) continue;
    const when = r[c.time].replace(/\//g, "-");
    const date = when.slice(0, 10);
    const time = /\d{1,2}:\d{2}/.exec(when.slice(10))?.[0]?.padStart(5, "0");
    out.push({
      kind,
      amount,
      date,
      ...(time ? { time } : {}),
      account: (c.category >= 0 && r[c.category]) || (kind === "income" ? incomeCategory : expenseCategory),
      fundingAccount: funding,
      ...(r[c.payee] && r[c.payee] !== "/" ? { payee: r[c.payee].slice(0, 100) } : {}),
      ...(c.item >= 0 && r[c.item] && r[c.item] !== "/" ? { description: r[c.item].slice(0, 200) } : {}),
      ...(c.note >= 0 && r[c.note] && r[c.note] !== "/" ? { note: r[c.note].slice(0, 500) } : {}),
      ...(c.id >= 0 && r[c.id] ? { importKey: `${source}:${r[c.id]}` } : {}),
    });
  }
  return { source, rows: out };
}
