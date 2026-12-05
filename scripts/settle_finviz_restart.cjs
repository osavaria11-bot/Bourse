"use strict";
// Settle the first simulated fills from independently verified regular closes.
// All inputs and outputs are private files outside this repository.
const fs = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict");
const [input, closesFile, output] = process.argv.slice(2);
assert.ok(input && closesFile && output && path.resolve(input) !== path.resolve(output),
  "Usage: node scripts/settle_finviz_restart.cjs current.json verified-closes.json new-state.json");
const state = JSON.parse(fs.readFileSync(input, "utf8"));
const {baseline_date, first_execution_date: day, first_execution_at: at} = state.restart;
const order = state.pending_orders.find(item => item.initial_entry);
assert.ok(order && order.execution_date === day && order.report_date === baseline_date, "Instruction initiale introuvable");
if (order.status === "EXECUTED") {
  assert.ok(state.dates.includes(day) && state.benchmark_position.initial_date === day, "Exécution enregistrée incohérente");
  fs.writeFileSync(output, JSON.stringify(state, null, 2) + "\n");
  console.log("Exécution initiale déjà comptabilisée.");
  process.exit(0);
}
const quotes = JSON.parse(fs.readFileSync(closesFile, "utf8"));
assert.equal(state.dates.at(-1), baseline_date, "État de départ incompatible");
assert.equal(order.status, "PENDING");
assert.equal(quotes.session_date, day);
assert.ok(Number.isFinite(Date.parse(quotes.observed_at)) && Date.parse(quotes.observed_at) >= Date.parse(at), "Séance inachevée");
const edition = state.editions.find(item => item.report_date === baseline_date);
assert.ok(edition?.published_at && order.published_at === edition.published_at && Date.parse(order.published_at) < Date.parse(at),
  "La publication vérifiée doit précéder la clôture d’exécution");
const sleeve = state.rank_6_20;
const legs = [
  ["top5", order.top5_target_weights, state.cash.top5, state.positions.top5],
  ["others", order.others_target_weights, state.cash.others, state.positions.others],
  ["rank_6_20", order.rank_6_20_target_weights, sleeve.cash, sleeve.positions],
  ["spy", {SPY:1}, state.benchmark_position.cash, {}]
];
const required = new Set(legs.flatMap(([,weights]) => Object.keys(weights)));
for (const ticker of required) {
  const close = quotes.quotes[ticker];
  assert.ok(close && Number.isFinite(close.price) && close.price > 0 && close.date === day &&
    close.price_type === "regular_session_close" && close.currency === "USD" && /^https:\/\//.test(close.source_url),
  "Cours de clôture vérifié requis pour " + ticker);
}
const window = {start:baseline_date,end:day,values:{}};
for (const [id, weights, cash, positions] of legs) {
  const values = Object.values(weights);
  const weight = values.reduce((total, value) => total + value, 0);
  assert.ok(Object.keys(positions).length === 0 && cash === 10000 &&
    values.every(value => Number.isFinite(value) && value > 0) && weight <= 1 + 1e-9, "Allocation initiale incohérente");
  const trades = id === "rank_6_20" ? sleeve.trades : state.trades;
  let balance = cash;
  for (const [ticker, target] of Object.entries(weights)) {
    const price = quotes.quotes[ticker].price;
    const notional = cash * target, quantity = notional / price;
    const q = quotes.quotes[ticker];
    (state.prices[ticker]??={})[day] = price;
    trades.push({date:day,portfolio:id,ticker,side:"BUY",quantity,price,notional,
      report_date:baseline_date,execution_at:at,source_url:q.source_url,price_type:q.price_type});
    positions[ticker] = quantity;
    balance -= notional;
  }
  if (Math.abs(balance) < 1e-8) balance = 0;
  assert.ok(balance >= 0, "Liquidités négatives");
  if (id === "rank_6_20") sleeve.cash = balance;
  else if (id === "spy") state.benchmark_position = {ticker:"SPY",initial_date:day,quantity:positions.SPY,
    initial_price:quotes.quotes.SPY.price,cash:balance,policy:"Achat-conservation, rendement de cours en USD"};
  else state.cash[id] = balance;
  const nav = balance + Object.entries(positions).reduce((sum,[ticker,quantity]) => sum + quantity * quotes.quotes[ticker].price, 0);
  assert.ok(Math.abs(nav - cash) < 1e-6, "Valeur à la première clôture non réconciliée");
  const series = id === "spy" ? state.benchmark : id === "rank_6_20" ? sleeve.values : state.values[id];
  series.push({date:day,nav:cash,daily_return:0,return_since_start:0});
  window.values[id] = {nav:cash,start_nav:cash,period_return:0,cumulative_return:0,gap_spy_period:0,gap_spy_cumulative:0,cash:balance};
}
for (const pending of [order, ...(sleeve.pending_orders??[])]) {
  pending.status = "EXECUTED";
  pending.executed_at = at;
}
edition.status = "EXECUTED";
edition.executed_at = at;
sleeve.status = "ACTIVE";
state.dates.push(day);
state.asof = at;
state.updated_at = new Date().toISOString();
state.restart.executed_at = at;
state.reporting_windows.push(window);
state.periods.push(window);
state.quote_observations.push({observed_at:quotes.observed_at,dates:[day],tickers:[...required],currency:"USD",
  price_type:"regular_session_close",prices:Object.fromEntries([...required].map(t => [t,{[day]:quotes.quotes[t].price}]))});
state.audit_log.push({date:state.updated_at,action:"initial_entry_settled",execution_at:at,report_date:baseline_date});
state.public_method_note = "Série ouverte à 10 000 USD par poche et pour SPY à la clôture du 4 décembre 2026. Première exécution simulée à la clôture du 7 décembre. Rendement de cours en USD hors dividendes, frais et impôts. L’historique précédent est archivé.";
fs.writeFileSync(output, JSON.stringify(state, null, 2) + "\n");
console.log("Première exécution simulée validée", day, "·", required.size, "clôtures ·", state.trades.length + sleeve.trades.length, "transactions simulées");
