import { COMPARABLE, QUESTION_NAMES } from "../src/sales/questions.ts";

// Every way to ask the sales tools for something.
export const CALLS: [string, Record<string, unknown>][] = [
	["describe_schema", {}],
	...QUESTION_NAMES.map((question): [string, Record<string, unknown>] => ["answer_business_question", { question, limit: 50 }]),
	["answer_business_question", { question: "customers_without_orders", from: "2027-01-01", limit: 50 }], // lists every customer
	["answer_business_question", { question: "products_without_sales", from: "2027-01-01", limit: 50 }], // and every product
	["list_orders", {}],
	...["month", "product", "customer"].map((by): [string, Record<string, unknown>] => ["get_sales_summary", { by, limit: 50 }]),
	...(Object.keys(COMPARABLE) as string[]).map((question): [string, Record<string, unknown>] => ["compare_designs", { question }]),
];
