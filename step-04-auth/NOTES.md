https://learn-mcp-step-04.rimshaammar-mcp.workers.dev/mcp

# Step 04 notes: Adding Authorization with Better Auth and D1

Route: Semester edition 
Hours: in class 3 · at home 10 · total 13.
Defence video:  https://drive.google.com/file/d/13bSiD6NIpLpYK8PkCXSMhu-fo8Ml2T8J/view## What I built and how to run it

<This step added sign-in to my notes server. I used Better Auth with a D1 database, so each person signs in with email and password. Every user belongs to a company with a role (admin or member). Notes are now private to the person who made them, and only an admin can use list_company_members. A security review found four problems, which I fixed, and all 86 tests pass.

To run it: npm install, then npm test to run the tests, npm run dev to try it locally, and npm run deploy to put it live on Cloudflare.>

## My decisions

I chose email and password over Google sign-in because it was simpler to set up and test on my own. I kept sign-up open so I could test with my own account. Step 04 has its own database and storage, so it doesn't touch my earlier steps. I accepted all four fixes from the security review, and I redeployed so they are live. I kept my secret out of the code and out of GitHub.

## Practice

Practice: 1 B, 2 C, 3 D, 4 A, 5 B, 6 C, 7 A, 8 D, 9 C, 10 A, 11 B, 12 D, 13 C, 14 B, 15 A

## Reflection

- What I learned: How to add sign-in to an MCP server with Better Auth and a D1 database, and how roles like admin and member decide what each user can see.
What was hard, and how I got past it: Setting the secret before the first deploy, and recording the defence video. A secrets file solved the first, and a short test recording made the second easier.
What I will learn next on my own: How company single sign-on works, and how to test security fixes on a live server without touching real data.