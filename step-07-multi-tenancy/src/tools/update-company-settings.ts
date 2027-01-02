import type { McpServer } from "@modelcontextprotocol/server";
import type { TenantContext } from "../tenant/context.ts";
import { CompanySettings, saveSettings } from "../tenant/settings.ts";
import { adminsOnly, CHANGES, logDatabaseError, toolError } from "./errors.ts";
import { describeSettings } from "./get-company-settings.ts";
import { logged } from "./log.ts";

// Strict: an unknown field, such as a company, is refused and not silently ignored.
const UpdateCompanySettingsInput = CompanySettings.partial()
	.strict()
	.refine((changes) => Object.values(changes).some((value) => value !== undefined), "Give at least one setting to change.");

export function registerUpdateCompanySettings(server: McpServer, tenant: TenantContext): void {
	server.registerTool(
		"update_company_settings",
		{
			title: "Change my company's settings (admins only)",
			description:
				"Change one or more settings of the user's own company, for everyone in it: its currency, the month its financial year starts, or the order total from which an order counts as large. Use this only when the user asks for the change, with the values they gave. Send only the settings that change; the others stay as they are. Only company admins can use it; anyone else gets a 403 error. Afterwards, tell the user what the settings are now.",
			inputSchema: UpdateCompanySettingsInput,
			outputSchema: CompanySettings,
			annotations: CHANGES,
		},
		logged(tenant, "update_company_settings", async (changes) => {
			if (tenant.role !== "admin") return adminsOnly("change the company's settings");
			try {
				const settings = await saveSettings(tenant, changes);
				return { content: [{ type: "text", text: `Saved. The company's settings are now:\n${describeSettings(settings)}` }], structuredContent: settings };
			} catch (error) {
				logDatabaseError(tenant, "update_company_settings", error);
				return toolError("The database didn't answer, so it isn't certain whether the settings were saved. Send the same change again: doing it twice is safe.");
			}
		}),
	);
}
