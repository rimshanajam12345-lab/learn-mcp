import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context.ts";
import { CompanySettings, readSettings } from "../tenant/settings.ts";
import { databaseUnavailable, READ_ONLY } from "./errors.ts";
import { logged } from "./log.ts";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The settings in words, for the apps that show the model only the text. */
export function describeSettings({ currency, fiscal_year_start, sales_threshold }: CompanySettings): string {
	return [
		`- Currency: ${currency}${currency === "USD" ? "" : " (sales are still saved and shown in US dollars, and nothing is converted)"}`,
		`- Financial year starts in: ${MONTHS[fiscal_year_start - 1]}`,
		`- Large order: ${sales_threshold === null ? "not set" : `${sales_threshold.toFixed(2)} US dollars or more`}`,
	].join("\n");
}

export function registerGetCompanySettings(server: McpServer, tenant: TenantContext): void {
	server.registerTool(
		"get_company_settings",
		{
			title: "See my company's settings",
			description:
				"Show the settings of the user's own company: its currency, the month its financial year starts, and the order total from which an order counts as large. Use this when the user asks about the settings, and before you answer a question about \"this financial year\" or \"large orders\", so you use the company's own rules. Every member may use it. After a change, an older answer can be shown for up to five minutes. It changes nothing.",
			inputSchema: z.object({}),
			outputSchema: CompanySettings,
			annotations: READ_ONLY,
		},
		logged(tenant, "get_company_settings", async () => {
			try {
				const settings = await readSettings(tenant);
				return { content: [{ type: "text", text: `Company settings:\n${describeSettings(settings)}` }], structuredContent: settings };
			} catch (error) {
				return databaseUnavailable(tenant, "get_company_settings", error);
			}
		}),
	);
}
