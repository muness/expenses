#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { google } from "googleapis";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "fs";
import { createServer } from "http";
import { URL } from "url";
import open from "open";
import { homedir } from "os";
import { dirname, join } from "path";

const CREDENTIALS_PATH =
  process.env.GMAIL_CREDENTIALS_PATH ||
  join(homedir(), ".gmail-mcp", "gcp-oauth.keys.json");
const TOKEN_PATH =
  process.env.GMAIL_TOKEN_PATH ||
  join(homedir(), ".gmail-mcp", "gmail-token.json");
const REDIRECT_PORT = Number(process.env.GMAIL_OAUTH_PORT || 3001);
const REDIRECT_URI = `http://localhost:${REDIRECT_PORT}/oauth2callback`;

class GmailExpensesMCP {
  constructor() {
    this.auth = null;
    this.gmail = null;
  }

  async loadCredentials() {
    let client_id = process.env.GMAIL_CLIENT_ID;
    let client_secret = process.env.GMAIL_CLIENT_SECRET;

    if ((!client_id || !client_secret) && existsSync(CREDENTIALS_PATH)) {
      const credentials = JSON.parse(readFileSync(CREDENTIALS_PATH, "utf8"));
      const block = credentials.installed || credentials.web || credentials;
      client_id = client_id || block.client_id;
      client_secret = client_secret || block.client_secret;
    }

    if (!client_id || !client_secret) {
      throw new Error(
        `Gmail OAuth credentials not found. Set GMAIL_CLIENT_ID + GMAIL_CLIENT_SECRET or save Google Desktop OAuth JSON at ${CREDENTIALS_PATH}`
      );
    }

    this.oauth2Client = new google.auth.OAuth2(
      client_id,
      client_secret,
      REDIRECT_URI
    );

    this.oauth2Client.on("tokens", (newTokens) => {
      const existing = existsSync(TOKEN_PATH)
        ? JSON.parse(readFileSync(TOKEN_PATH, "utf8"))
        : {};
      this.saveTokens({ ...existing, ...newTokens });
    });

    if (existsSync(TOKEN_PATH)) {
      const tokens = JSON.parse(readFileSync(TOKEN_PATH, "utf8"));
      this.oauth2Client.setCredentials(tokens);
      this.gmail = google.gmail({ version: "v1", auth: this.oauth2Client });
      return true;
    }
    return false;
  }

  saveTokens(tokens) {
    mkdirSync(dirname(TOKEN_PATH), { recursive: true });
    writeFileSync(TOKEN_PATH, JSON.stringify(tokens, null, 2), { mode: 0o600 });
  }

  async authenticate() {
    await this.loadCredentials();

    const authUrl = this.oauth2Client.generateAuthUrl({
      access_type: "offline",
      prompt: "consent",
      scope: ["https://www.googleapis.com/auth/gmail.modify"],
    });

    return new Promise((resolve, reject) => {
      const server = createServer(async (req, res) => {
        const url = new URL(req.url, `http://localhost:${REDIRECT_PORT}`);

        if (url.pathname === "/oauth2callback") {
          const code = url.searchParams.get("code");
          const error = url.searchParams.get("error");

          if (error) {
            res.writeHead(400, { "Content-Type": "text/html" });
            res.end(`<h1>Gmail Auth Error</h1><p>${error}</p>`);
            server.close();
            reject(new Error(`OAuth error: ${error}`));
            return;
          }

          if (code) {
            try {
              const { tokens } = await this.oauth2Client.getToken(code);
              this.oauth2Client.setCredentials(tokens);
              this.saveTokens(tokens);
              this.gmail = google.gmail({ version: "v1", auth: this.oauth2Client });

              res.writeHead(200, { "Content-Type": "text/html" });
              res.end("<h1>Gmail authentication successful!</h1><p>You can close this window.</p>");
              server.close();
              resolve(true);
            } catch (err) {
              res.writeHead(500, { "Content-Type": "text/html" });
              res.end(`<h1>Error</h1><p>${err.message}</p>`);
              server.close();
              reject(err);
            }
          }
        }
      });

      server.listen(REDIRECT_PORT, async () => {
        console.error(`Opening browser for Gmail authentication (${REDIRECT_URI})...`);
        await open(authUrl);
      });

      setTimeout(() => {
        server.close();
        reject(new Error("Authentication timed out after 5 minutes"));
      }, 300000);
    });
  }

  async ensureAuthenticated() {
    const hasTokens = await this.loadCredentials().catch(() => false);
    if (!hasTokens || !this.gmail) {
      await this.authenticate();
    }
    return true;
  }

  async searchEmails(query = "is:starred", maxResults = 20) {
    await this.ensureAuthenticated();

    const response = await this.gmail.users.messages.list({
      userId: "me",
      q: query,
      maxResults,
    });

    if (!response.data.messages) {
      return [];
    }

    const emails = await Promise.all(
      response.data.messages.map(async (msg) => {
        const detail = await this.gmail.users.messages.get({
          userId: "me",
          id: msg.id,
          format: "metadata",
          metadataHeaders: ["From", "Subject", "Date"],
        });

        const headers = detail.data.payload.headers;
        return {
          id: msg.id,
          threadId: detail.data.threadId,
          labelIds: detail.data.labelIds || [],
          snippet: detail.data.snippet,
          from: headers.find((h) => h.name === "From")?.value,
          subject: headers.find((h) => h.name === "Subject")?.value,
          date: headers.find((h) => h.name === "Date")?.value,
          hasAttachments: detail.data.payload.parts?.some(
            (p) => p.filename && p.filename.length > 0
          ),
        };
      })
    );

    return emails;
  }

  async listStarredEmails(maxResults = 20) {
    return this.searchEmails("is:starred -label:xero/processed -label:xero/skipped", maxResults);
  }

  async getEmailContent(messageId, saveHtmlPath = null) {
    await this.ensureAuthenticated();

    const response = await this.gmail.users.messages.get({
      userId: "me",
      id: messageId,
      format: "full",
    });

    const headers = response.data.payload.headers;
    const parts = response.data.payload.parts || [response.data.payload];

    let textBody = "";
    let htmlBody = "";
    const attachments = [];

    const extractParts = (items) => {
      for (const part of items) {
        if (part.mimeType === "text/plain" && part.body?.data && !textBody) {
          textBody = Buffer.from(part.body.data, "base64url").toString("utf8");
        } else if (part.mimeType === "text/html" && part.body?.data && !htmlBody) {
          htmlBody = Buffer.from(part.body.data, "base64url").toString("utf8");
        } else if (part.filename && part.body?.attachmentId) {
          attachments.push({
            filename: part.filename,
            mimeType: part.mimeType,
            attachmentId: part.body.attachmentId,
            size: part.body.size,
          });
        }
        if (part.parts) {
          extractParts(part.parts);
        }
      }
    };

    extractParts(parts);

    let savedHtmlPath = null;
    if (saveHtmlPath && htmlBody) {
      mkdirSync(dirname(saveHtmlPath), { recursive: true });
      writeFileSync(saveHtmlPath, htmlBody, "utf8");
      savedHtmlPath = saveHtmlPath;
    }

    return {
      id: messageId,
      threadId: response.data.threadId,
      labelIds: response.data.labelIds || [],
      from: headers.find((h) => h.name === "From")?.value,
      subject: headers.find((h) => h.name === "Subject")?.value,
      date: headers.find((h) => h.name === "Date")?.value,
      body: (textBody || htmlBody).substring(0, 12000),
      hasHtml: Boolean(htmlBody),
      savedHtmlPath,
      attachments,
    };
  }

  async getAttachment(messageId, attachmentId, filename, outputPath = null) {
    await this.ensureAuthenticated();

    const response = await this.gmail.users.messages.attachments.get({
      userId: "me",
      messageId,
      id: attachmentId,
    });

    const data = Buffer.from(response.data.data, "base64url");
    const targetPath = outputPath || `/tmp/${filename}`;
    mkdirSync(dirname(targetPath), { recursive: true });
    writeFileSync(targetPath, data);

    return {
      filename,
      path: targetPath,
      size: data.length,
    };
  }

  async ensureLabel(labelName) {
    await this.ensureAuthenticated();
    const list = await this.gmail.users.labels.list({ userId: "me" });
    const existing = (list.data.labels || []).find(
      (l) => l.name?.toLowerCase() === labelName.toLowerCase()
    );
    if (existing) return existing;

    const created = await this.gmail.users.labels.create({
      userId: "me",
      requestBody: {
        name: labelName,
        labelListVisibility: "labelShow",
        messageListVisibility: "show",
      },
    });
    return created.data;
  }

  async labelEmail(messageId, labelName, removeStar = false) {
    await this.ensureAuthenticated();
    const label = await this.ensureLabel(labelName);
    const requestBody = { addLabelIds: [label.id] };
    if (removeStar) {
      requestBody.removeLabelIds = ["STARRED"];
    }
    await this.gmail.users.messages.modify({
      userId: "me",
      id: messageId,
      requestBody,
    });
    return { success: true, messageId, labelId: label.id, labelName: label.name, removedStar: removeStar };
  }

  async unstarEmail(messageId) {
    await this.ensureAuthenticated();

    await this.gmail.users.messages.modify({
      userId: "me",
      id: messageId,
      requestBody: {
        removeLabelIds: ["STARRED"],
      },
    });

    return { success: true, messageId };
  }
}

// MCP Server setup
const gmailExpenses = new GmailExpensesMCP();

const server = new Server(
  { name: "gmail-expenses", version: "0.1.0" },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "gmail_list_starred",
      description: "List starred emails excluding xero/processed and xero/skipped",
      inputSchema: {
        type: "object",
        properties: {
          maxResults: { type: "number", description: "Max emails to return (default 20)" },
        },
      },
    },
    {
      name: "gmail_search",
      description: "Search Gmail using standard Gmail query syntax (e.g. 'is:starred', 'from:anthropic receipt')",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Gmail search query" },
          maxResults: { type: "number", description: "Max emails to return (default 20)" },
        },
        required: ["query"],
      },
    },
    {
      name: "gmail_get_email",
      description: "Get full content of an email including body, attachments, and optional HTML export for PDF rendering",
      inputSchema: {
        type: "object",
        properties: {
          messageId: { type: "string", description: "The email message ID" },
          saveHtmlPath: { type: "string", description: "Optional file path to save the raw HTML body (for html-to-pdf.cjs)" },
        },
        required: ["messageId"],
      },
    },
    {
      name: "gmail_get_attachment",
      description: "Download an email attachment to a local file",
      inputSchema: {
        type: "object",
        properties: {
          messageId: { type: "string", description: "The email message ID" },
          attachmentId: { type: "string", description: "The attachment ID" },
          filename: { type: "string", description: "The filename" },
          outputPath: { type: "string", description: "Optional exact output path (defaults to /tmp/<filename>)" },
        },
        required: ["messageId", "attachmentId", "filename"],
      },
    },
    {
      name: "gmail_label",
      description: "Apply a Gmail label (creating it if needed, e.g. 'xero/processed' or 'xero/skipped') and optionally unstar",
      inputSchema: {
        type: "object",
        properties: {
          messageId: { type: "string", description: "The email message ID" },
          labelName: { type: "string", description: "Label name (e.g. xero/processed, xero/skipped)" },
          removeStar: { type: "boolean", description: "Also remove STARRED label (default false)" },
        },
        required: ["messageId", "labelName"],
      },
    },
    {
      name: "gmail_unstar",
      description: "Remove star from an email after processing",
      inputSchema: {
        type: "object",
        properties: {
          messageId: { type: "string", description: "The email message ID" },
        },
        required: ["messageId"],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    switch (name) {
      case "gmail_list_starred": {
        const emails = await gmailExpenses.listStarredEmails(args.maxResults || 20);
        return {
          content: [{ type: "text", text: JSON.stringify(emails, null, 2) }],
        };
      }

      case "gmail_search": {
        const emails = await gmailExpenses.searchEmails(args.query, args.maxResults || 20);
        return {
          content: [{ type: "text", text: JSON.stringify(emails, null, 2) }],
        };
      }

      case "gmail_get_email": {
        const email = await gmailExpenses.getEmailContent(
          args.messageId,
          args.saveHtmlPath || null
        );
        return {
          content: [{ type: "text", text: JSON.stringify(email, null, 2) }],
        };
      }

      case "gmail_get_attachment": {
        const result = await gmailExpenses.getAttachment(
          args.messageId,
          args.attachmentId,
          args.filename,
          args.outputPath || null
        );
        return {
          content: [
            {
              type: "text",
              text: `Attachment saved to ${result.path} (${result.size} bytes). Use the Read tool to view it.`,
            },
          ],
        };
      }

      case "gmail_label": {
        const result = await gmailExpenses.labelEmail(
          args.messageId,
          args.labelName,
          Boolean(args.removeStar)
        );
        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        };
      }

      case "gmail_unstar": {
        const result = await gmailExpenses.unstarEmail(args.messageId);
        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        };
      }

      default:
        return { content: [{ type: "text", text: `Unknown tool: ${name}` }] };
    }
  } catch (error) {
    return {
      content: [{ type: "text", text: `Error: ${error.message}` }],
      isError: true,
    };
  }
});

if (process.argv[2] === "auth") {
  await gmailExpenses.authenticate();
  console.log(`Authenticated Gmail and saved tokens to ${TOKEN_PATH}`);
  process.exit(0);
}

const transport = new StdioServerTransport();
await server.connect(transport);
