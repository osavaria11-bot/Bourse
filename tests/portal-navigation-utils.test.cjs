"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {componentPage} = require("./portal-navigation.cjs");

test("component navigation re-resolves a chart replaced before reading its ancestry", async () => {
  let route = "allocations", reads = 0, focused = false, scrolls = 0, clicks = 0;
  const chart = {
    first() {return this;},
    async waitFor(options) {
      if (options.state === "visible") assert.equal(route, "overview");
    },
    async evaluate(describe) {
      reads++;
      // The first handle has been removed by a refresh after locator resolution.
      if (reads === 1) return describe({isConnected: false, closest() {return null;}});
      return describe({isConnected: true, closest(selector) {
        return {".portal-panel": {id: "panel-portefeuilles-overview"},
          ".portal-page": {dataset: {page: "portefeuilles"}}, "#portfolio": {id: "portfolio"}}[selector] || null;
      }});
    },
    async isHidden() {return route !== "overview";},
    async focus() {assert.equal(route, "overview"); focused = true;},
    async scrollIntoViewIfNeeded() {
      if (++scrolls === 1) throw new Error("Element is not attached to the DOM");
      assert.equal(route, "overview");
    },
    async click() {clicks++; throw new Error("Element is not attached to the DOM");},
  };
  const page = {
    async addInitScript() {},
    locator(selector) {
      if (selector === "#portfolioChart svg") return chart;
      if (selector === "#page-portefeuilles") return {async isHidden() {return false;}};
      if (selector === "#panel-portefeuilles-overview") return {async isHidden() {return route !== "overview";}};
      if (selector === '#page-portefeuilles .portal-tabs [data-tab="overview"]')
        return {async click() {route = "overview";}};
      throw new Error("Unexpected navigation: " + selector);
    },
    getByRole() {},
    waitForSelector() {},
  };
  const component = await componentPage({async newPage() {return page;}});
  await component.locator("#portfolioChart svg").focus();
  assert.equal(reads, 2);
  assert.ok(focused);
  await component.locator("#portfolioChart svg").scrollIntoViewIfNeeded();
  assert.equal(scrolls, 2);
  await assert.rejects(component.locator("#portfolioChart svg").click(), /not attached/);
  assert.equal(clicks, 1, "potentially effective clicks are never replayed");
});
