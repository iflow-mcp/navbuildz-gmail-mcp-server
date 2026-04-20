#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { google } from "googleapis";
import { TokenStore } from "./token-store.js";

// Simple token store for stdio mode
const tokenStore = new TokenStore();

// Get config from environment
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "";
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || "";
const ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || "default-encryption-key-32-char";

// OAuth2 client
function makeOAuth2Client() {
  return new google.auth.OAuth2(
    GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET,
    "urn:ietf:wg:oauth:2.0:oob"
  );
}

async function getGmailServiceForAccount(email: string) {
  const refreshToken = tokenStore.getRefreshToken(email);
  if (!refreshToken) {
    throw new Error(`Account "${email}" is not connected.`);
  }

  const oauth2 = makeOAuth2Client();
  oauth2.setCredentials({ refresh_token: refreshToken });

  const { token } = await oauth2.getAccessToken();
  if (!token) {
    throw new Error(`Failed to get access token for "${email}".`);
  }

  // Import GmailService dynamically
  const { GmailService } = await import("./gmail-service.js");
  return new GmailService(token);
}

function resolveAccounts(account: string): string[] {
  if (account.toLowerCase() === "all") {
    const all = tokenStore.listAccounts().map((a) => a.email);
    if (all.length === 0) {
      throw new Error("No accounts connected.");
    }
    return all;
  }
  if (!tokenStore.hasAccount(account)) {
    throw new Error(`Account "${account}" is not connected.`);
  }
  return [account];
}

async function main() {
  const server = new McpServer({
    name: "gmail-mcp-server",
    version: "1.0.0",
  });

  // ---- list_accounts ----
  server.tool(
    "list_accounts",
    "List all connected Gmail accounts.",
    {},
    async () => {
      const accounts = tokenStore.listAccounts();
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                connected_accounts: accounts,
                usage_hint: "Use any email address as the 'account' parameter.",
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  // ---- list_emails ----
  server.tool(
    "list_emails",
    "Search and list emails. Supports Gmail search syntax.",
    {
      account: z.string().describe("Email address or 'all'"),
      query: z.string().optional().describe("Gmail search query"),
      max_results: z.number().min(1).max(100).default(20),
    },
    async ({ account, query, max_results }) => {
      const accounts = resolveAccounts(account);
      const allResults = [];

      for (const email of accounts) {
        try {
          const gmail = await getGmailServiceForAccount(email);
          const emails = await gmail.listEmails(query, max_results);
          allResults.push({ account: email, emails });
        } catch (err: any) {
          allResults.push({ account: email, emails: [] });
        }
      }

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(allResults, null, 2),
          },
        ],
      };
    }
  );

  // ---- get_email ----
  server.tool(
    "get_email",
    "Get full email content.",
    {
      account: z.string().describe("Email address"),
      message_id: z.string().describe("Gmail message ID"),
    },
    async ({ account, message_id }) => {
      const gmail = await getGmailServiceForAccount(account);
      const email = await gmail.getEmail(message_id);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ account, ...email }, null, 2),
          },
        ],
      };
    }
  );

  // ---- archive_email ----
  server.tool(
    "archive_email",
    "Archive an email.",
    {
      account: z.string().describe("Email address"),
      message_id: z.string().describe("Gmail message ID"),
    },
    async ({ account, message_id }) => {
      const gmail = await getGmailServiceForAccount(account);
      const result = await gmail.archiveEmail(message_id);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              account,
              ...result,
              message: `Email ${message_id} archived.`,
            }),
          },
        ],
      };
    }
  );

  // ---- apply_label ----
  server.tool(
    "apply_label",
    "Apply a label to an email.",
    {
      account: z.string().describe("Email address"),
      message_id: z.string().describe("Gmail message ID"),
      label_name: z.string().describe("Label name"),
    },
    async ({ account, message_id, label_name }) => {
      const gmail = await getGmailServiceForAccount(account);
      const result = await gmail.applyLabel(message_id, label_name);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              account,
              ...result,
              message: `Label "${label_name}" applied.`,
            }),
          },
        ],
      };
    }
  );

  // ---- unsubscribe_email ----
  server.tool(
    "unsubscribe_email",
    "Unsubscribe from mailing list.",
    {
      account: z.string().describe("Email address"),
      message_id: z.string().describe("Gmail message ID"),
    },
    async ({ account, message_id }) => {
      const gmail = await getGmailServiceForAccount(account);
      const result = await gmail.unsubscribeEmail(message_id);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ account, ...result }, null, 2),
          },
        ],
      };
    }
  );

  // ---- batch_process ----
  server.tool(
    "batch_process",
    "Batch process emails.",
    {
      account: z.string().describe("Email address or 'all'"),
      query: z.string().describe("Gmail search query"),
      max_results: z.number().min(1).max(100).default(20),
    },
    async ({ account, query, max_results }) => {
      const accounts = resolveAccounts(account);
      const allResults = [];

      for (const email of accounts) {
        try {
          const gmail = await getGmailServiceForAccount(email);
          const emails = await gmail.batchProcess(query, max_results);
          allResults.push({ account: email, emails });
        } catch (err: any) {
          allResults.push({ account: email, emails: [] });
        }
      }

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                total: allResults.reduce((n, r) => n + r.emails.length, 0),
                query,
                results: allResults,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error) => {
  console.error("Server error:", error);
  process.exit(1);
});