import { describe, it, expect } from "vitest";
import { detectIntent } from "../../src/modules/bi-assistant/intent.js";

const intentOf = (q: string) => detectIntent(q).intent;

describe("detectIntent", () => {
  it.each([
    ["total sales this year", "sales_summary"],
    ["how much did we bill last month", "sales_summary"],
    ["top 10 customers", "top_customers"],
    ["who are our biggest customers", "top_customers"],
    ["compare this month vs last month", "compare_periods"],
    ["sales growth this quarter", "compare_periods"],
    ["monthly sales trend", "sales_trend"],
    ["outstanding balance", "outstanding"],
    ["which customers are overdue", "outstanding"],
    ["customers who have not ordered in 60 days", "lapsed_customers"],
    ["sales by salesperson", "salesperson_summary"],
    ["bill 3952", "bill_lookup"],
    ["invoice no. 120", "bill_lookup"],
    ["when was the data last synced", "data_freshness"],
    ["which products sold most", "product_question"],
    ["pending dispatch", "fulfilment_question"],
    ["tell me about the customer", "customer_profile"],
    ["help", "help"],
  ])("%s → %s", (q, expected) => {
    expect(intentOf(q)).toBe(expected);
  });

  it("returns null for questions it does not understand (never guesses)", () => {
    expect(intentOf("what is the weather in Delhi")).toBeNull();
    expect(intentOf("what about last month?")).toBeNull(); // a follow-up: intent comes from the previous question
  });

  it("extracts top-N, bill number and day windows", () => {
    expect(detectIntent("top 5 customers").topN).toBe(5);
    expect(detectIntent("bill no 3952").billNo).toBe("3952");
    expect(detectIntent("not ordered in 45 days").days).toBe(45);
  });

  it("flags references back to the previous answer", () => {
    expect(detectIntent("outstanding for them").refersBack).toBe(true);
    expect(detectIntent("and for last year").refersBack).toBe(true);
    expect(detectIntent("total sales").refersBack).toBe(false);
  });
});
