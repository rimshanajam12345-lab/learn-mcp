/** The style shared by the sign-in, choose-company and consent pages. */
export const STYLE = `
:root { color-scheme: light dark; font-family: system-ui, sans-serif; line-height: 1.5; }
main { max-width: 24rem; margin: 10vh auto; padding: 0 1rem; }
h1 { font-size: 1.4rem; }
form, .choices { display: grid; gap: 0.75rem; }
label { display: grid; gap: 0.25rem; }
input, button { font: inherit; padding: 0.6rem; border: 1px solid #888; border-radius: 0.4rem; }
button { cursor: pointer; }
button.primary { background: #1f5fbf; border-color: #1f5fbf; color: #fff; }
dt { font-weight: 600; }
dd { margin: 0 0 0.5rem; overflow-wrap: anywhere; }
#message { color: #c62828; min-height: 1.5rem; }
`;

/**
 * The script for all the pages. It sends what the person entered to Better Auth
 * and then opens the address Better Auth answers with: the next page, or the AI
 * app. location.search is the signed sign-in request; it goes back unchanged as
 * oauth_query, and Better Auth refuses it if anything was altered.
 */
export const SCRIPT = `
const message = document.getElementById("message");
const query = location.search.slice(1);
const oauth = new URLSearchParams(query).has("sig") ? { oauth_query: query } : {};

async function post(path, body) {
	const response = await fetch("/api/auth" + path, {
		method: "POST",
		headers: { "content-type": "application/json", accept: "application/json" },
		body: JSON.stringify(body),
	});
	const data = await response.json().catch(() => null);
	if (response.status === 429) throw new Error("Too many tries. Wait a minute, then try again.");
	if (!response.ok) throw new Error(data?.message || data?.error_description || "Something went wrong. Please try again.");
	return data;
}

function go(url) {
	const next = new URL(url, location.href);
	if (["javascript:", "data:", "blob:", "vbscript:"].includes(next.protocol)) throw new Error("That address can't be opened.");
	location.assign(next.href);
}

function run(element, event, action) {
	element?.addEventListener(event, async (e) => {
		e.preventDefault();
		message.textContent = "";
		const buttons = document.querySelectorAll("button");
		buttons.forEach((b) => (b.disabled = true));
		try {
			await action(e);
		} catch (error) {
			message.textContent = error.message;
			buttons.forEach((b) => (b.disabled = false));
		}
	});
}

const form = document.querySelector("form[data-action]");
run(form, "submit", async () => {
	const signUp = form.dataset.action === "sign-up";
	const fields = Object.fromEntries(new FormData(form));
	let result = await post(signUp ? "/sign-up/email" : "/sign-in/email", { ...fields, ...oauth });
	// An app can ask for the sign-up page itself. Then Better Auth waits to hear that signing up is done.
	if (signUp && result?.url && new URL(result.url, location.href).pathname === location.pathname) {
		result = await post("/oauth2/continue", { created: true, ...oauth });
	}
	if (result?.url) return go(result.url);
	// Someone who came here from an invitation goes back to it.
	const invitation = new URLSearchParams(query).get("invitation");
	if (invitation) return go("/accept-invitation?invitation=" + encodeURIComponent(invitation));
	form.replaceWith("You are signed in. To see your sales, add this server as a connector in Claude or ChatGPT.");
});

document.querySelectorAll("button[data-company]").forEach((button) =>
	run(button, "click", async () => {
		await post("/organization/set-active", { organizationId: button.dataset.company });
		go((await post("/oauth2/continue", { postLogin: true, ...oauth })).url);
	}),
);

document.querySelectorAll("button[data-accept]").forEach((button) =>
	run(button, "click", async () => {
		const accept = button.dataset.accept === "true";
		// Approve exactly the company this page shows, even if another tab changed it since.
		if (accept) await post("/organization/set-active", { organizationId: button.dataset.org });
		go((await post("/oauth2/consent", { accept, ...oauth })).url);
	}),
);

document.querySelectorAll("button[data-invitation]").forEach((button) =>
	run(button, "click", async () => {
		await post("/organization/accept-invitation", { invitationId: button.dataset.invitation });
		button.closest("section").replaceWith("You have joined. To work with this company, connect this server again in Claude or ChatGPT and choose it.");
	}),
);

run(document.getElementById("switch-account"), "click", async () => {
	await post("/sign-out", {});
	go("/sign-in" + location.search);
});
`;
