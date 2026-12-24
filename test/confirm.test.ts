import { expect, it } from "vitest";
import { Confirmations } from "../src/confirm.ts";

it("redeems a token once, for the call it was issued for", () => {
  const c = new Confirmations();
  const token = c.issue({ tool: "x", args: { a: 1, b: 2 } }, "pin");
  expect(c.redeem(token, { tool: "x", args: { b: 2, a: 1 } })).toEqual({ pin: "pin" });
  expect(c.redeem(token, { tool: "x", args: { a: 1, b: 2 } })).toBeUndefined();
});

it("refuses a token for different arguments, and spends it", () => {
  const c = new Confirmations();
  const token = c.issue({ tool: "x", args: { a: 1 } });
  expect(c.redeem(token, { tool: "x", args: { a: 2 } })).toBeUndefined();
  expect(c.redeem(token, { tool: "x", args: { a: 1 } })).toBeUndefined();
});

it("expires tokens after five minutes", () => {
  let now = 0;
  const c = new Confirmations(() => now);
  const token = c.issue({ tool: "x" });
  now = 5 * 60_000;
  expect(c.redeem(token, { tool: "x" })).toBeUndefined();
});

it("refuses a token it never issued", () => {
  expect(new Confirmations().redeem("nope", {})).toBeUndefined();
});
