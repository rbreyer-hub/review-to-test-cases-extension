// Service worker: orchestrates Linear + GitHub + Anthropic calls.

const LINEAR_API = "https://api.linear.app/graphql";
const ANTHROPIC_API = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    try {
      if (msg.type === "generate") {
        sendResponse({ ok: true, ...(await generateFlow(msg)) });
      } else if (msg.type === "create") {
        sendResponse({ ok: true, created: await createFlow(msg) });
      } else {
        sendResponse({ ok: false, error: "Unknown message type" });
      }
    } catch (e) {
      console.error(e);
      sendResponse({ ok: false, error: e.message || String(e) });
    }
  })();
  return true; // keep channel open for async response
});

// ---------- flows ----------

async function generateFlow({ ticket, assignee }) {
  const cfg = await getConfig();
  if (!cfg.linearKey) throw new Error("Linear API key not set.");
  if (!cfg.anthropicKey) throw new Error("Anthropic API key not set.");

  const identifier = parseTicketIdentifier(ticket);
  if (!identifier) throw new Error("Could not parse a Linear ticket ID from the input.");

  const issue = await linearGetIssue(cfg.linearKey, identifier);
  if (!issue) throw new Error(`Linear ticket ${identifier} not found.`);

  const prUrl = findPrUrl(issue);
  let pr = null;
  if (prUrl) {
    try {
      pr = await githubGetPr(cfg.githubKey, prUrl);
    } catch (e) {
      console.warn("GitHub PR fetch failed:", e);
    }
  }

  const existingTitles = (issue.children?.nodes || []).map((c) => c.title);

  const draft = await anthropicDraftTestCases(
    cfg.anthropicKey,
    cfg.model || "claude-opus-4-7",
    { issue, pr, existingTitles }
  );

  return {
    draft,
    context: {
      issueId: issue.id,
      identifier: issue.identifier,
      teamId: issue.team.id,
      projectId: issue.project?.id || null
    }
  };
}

async function createFlow({ context, assignee, testCases }) {
  const cfg = await getConfig();
  if (!cfg.linearKey) throw new Error("Linear API key not set.");

  const [labelId, stateId, assigneeId] = await Promise.all([
    linearFindOrCreateLabel(cfg.linearKey, context.teamId, "Test Case"),
    linearFindState(cfg.linearKey, context.teamId, "Todo"),
    linearResolveUser(cfg.linearKey, assignee)
  ]);

  if (!stateId) throw new Error("Could not find a 'Todo' workflow state on this team.");
  if (!assigneeId) throw new Error(`Could not find a Linear user matching "${assignee}".`);

  const created = [];
  for (const tc of testCases) {
    const res = await linearCreateIssue(cfg.linearKey, {
      teamId: context.teamId,
      projectId: context.projectId,
      parentId: context.issueId,
      title: tc.title,
      description: tc.description,
      labelIds: labelId ? [labelId] : [],
      stateId,
      assigneeId
    });
    created.push(res);
  }
  return created;
}

// ---------- config ----------

async function getConfig() {
  return chrome.storage.local.get([
    "linearKey",
    "githubKey",
    "anthropicKey",
    "model",
    "defaultAssignee"
  ]);
}

// ---------- input parsing ----------

function parseTicketIdentifier(input) {
  if (!input) return null;
  const s = input.trim();
  // URL: https://linear.app/workspace/issue/ENG-1234/slug
  const urlMatch = s.match(/linear\.app\/[^/]+\/issue\/([A-Z]{1,10}-\d+)/i);
  if (urlMatch) return urlMatch[1].toUpperCase();
  // Bare ID
  const idMatch = s.match(/^([A-Z]{1,10}-\d+)$/i);
  if (idMatch) return idMatch[1].toUpperCase();
  return null;
}

function findPrUrl(issue) {
  for (const a of issue.attachments?.nodes || []) {
    if (/github\.com\/[^/]+\/[^/]+\/pull\/\d+/.test(a.url || "")) return a.url;
  }
  const body = issue.description || "";
  const m = body.match(/https?:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+/);
  return m ? m[0] : null;
}

// ---------- Linear ----------

async function linearGraphql(key, query, variables = {}) {
  const res = await fetch(LINEAR_API, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": key.startsWith("lin_") ? key : `Bearer ${key}`
    },
    body: JSON.stringify({ query, variables })
  });
  if (!res.ok) throw new Error(`Linear HTTP ${res.status}: ${await res.text()}`);
  const json = await res.json();
  if (json.errors?.length) throw new Error("Linear: " + json.errors.map((e) => e.message).join("; "));
  return json.data;
}

async function linearGetIssue(key, identifier) {
  const data = await linearGraphql(
    key,
    `query($id: String!) {
      issue(id: $id) {
        id
        identifier
        title
        description
        team { id name }
        project { id name }
        attachments(first: 50) { nodes { url subtitle title } }
        children(first: 100) { nodes { id identifier title } }
      }
    }`,
    { id: identifier }
  );
  return data.issue;
}

async function linearFindState(key, teamId, name) {
  const data = await linearGraphql(
    key,
    `query($teamId: String!) {
      workflowStates(filter: { team: { id: { eq: $teamId } } }) {
        nodes { id name type }
      }
    }`,
    { teamId }
  );
  const exact = data.workflowStates.nodes.find(
    (s) => s.name.toLowerCase() === name.toLowerCase()
  );
  if (exact) return exact.id;
  // Fallback: any "unstarted" state
  const unstarted = data.workflowStates.nodes.find((s) => s.type === "unstarted");
  return unstarted?.id || null;
}

async function linearFindOrCreateLabel(key, teamId, name) {
  const data = await linearGraphql(
    key,
    `query($teamId: String!) {
      issueLabels(filter: { team: { id: { eq: $teamId } } }) {
        nodes { id name }
      }
    }`,
    { teamId }
  );
  const existing = data.issueLabels.nodes.find(
    (l) => l.name.toLowerCase() === name.toLowerCase()
  );
  if (existing) return existing.id;

  const createData = await linearGraphql(
    key,
    `mutation($input: IssueLabelCreateInput!) {
      issueLabelCreate(input: $input) {
        success
        issueLabel { id }
      }
    }`,
    { input: { name, teamId } }
  );
  return createData.issueLabelCreate.issueLabel?.id || null;
}

async function linearResolveUser(key, name) {
  if (!name) return null;
  const data = await linearGraphql(
    key,
    `query { users(first: 250) { nodes { id name displayName email active } } }`
  );
  const lc = name.toLowerCase().trim();
  const active = data.users.nodes.filter((u) => u.active);
  let m =
    active.find((u) => (u.name || "").toLowerCase() === lc) ||
    active.find((u) => (u.displayName || "").toLowerCase() === lc) ||
    active.find((u) => (u.email || "").toLowerCase() === lc) ||
    active.find((u) => (u.name || "").toLowerCase().includes(lc)) ||
    active.find((u) => (u.displayName || "").toLowerCase().includes(lc));
  return m?.id || null;
}

async function linearCreateIssue(key, input) {
  const issueInput = {
    teamId: input.teamId,
    parentId: input.parentId,
    title: input.title,
    description: input.description,
    labelIds: input.labelIds,
    stateId: input.stateId,
    assigneeId: input.assigneeId
  };
  if (input.projectId) issueInput.projectId = input.projectId;
  const data = await linearGraphql(
    key,
    `mutation($input: IssueCreateInput!) {
      issueCreate(input: $input) {
        success
        issue { id identifier title url }
      }
    }`,
    { input: issueInput }
  );
  const issue = data.issueCreate.issue;
  if (!issue) throw new Error("Linear refused to create the issue.");
  return issue;
}

// ---------- GitHub ----------

async function githubGetPr(token, prUrl) {
  const m = prUrl.match(/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/);
  if (!m) return null;
  const [, owner, repo, number] = m;
  const headers = { Accept: "application/vnd.github+json" };
  if (token) headers.Authorization = `Bearer ${token}`;

  const [prRes, filesRes] = await Promise.all([
    fetch(`https://api.github.com/repos/${owner}/${repo}/pulls/${number}`, { headers }),
    fetch(`https://api.github.com/repos/${owner}/${repo}/pulls/${number}/files?per_page=100`, { headers })
  ]);
  if (!prRes.ok) throw new Error(`GitHub HTTP ${prRes.status}`);
  const pr = await prRes.json();
  const files = filesRes.ok ? await filesRes.json() : [];

  const trimmedFiles = files.slice(0, 30).map((f) => ({
    filename: f.filename,
    status: f.status,
    additions: f.additions,
    deletions: f.deletions,
    patch: (f.patch || "").slice(0, 6000)
  }));
  return {
    url: prUrl,
    title: pr.title,
    body: (pr.body || "").slice(0, 4000),
    state: pr.state,
    base: pr.base?.ref,
    head: pr.head?.ref,
    files: trimmedFiles
  };
}

// ---------- Anthropic ----------

async function anthropicDraftTestCases(key, model, { issue, pr, existingTitles }) {
  const prompt = buildPrompt(issue, pr, existingTitles);

  const body = {
    model,
    max_tokens: 4096,
    system: [
      "You are a senior QA engineer.",
      "You write test cases that are detailed but succinct — one scenario per case.",
      "Descriptions use two sections only: '## Steps' (numbered, terse, executable) and '## Expected behavior' (observable outcomes).",
      "NEVER include pass/fail, results, status notes, priority, or severity in the description.",
      "NEVER duplicate scenarios that existing sub-issues already cover.",
      "Cover happy path, edge cases, error paths, permission variants, and regression risk."
    ].join(" "),
    tools: [
      {
        name: "submit_test_cases",
        description: "Return the drafted QA test cases.",
        input_schema: {
          type: "object",
          properties: {
            testCases: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  title: { type: "string", description: "Action-oriented, one sentence. 'Verify X when Y'." },
                  description: { type: "string", description: "Markdown with '## Steps' (numbered) and '## Expected behavior' (bulleted). No pass/fail." }
                },
                required: ["title", "description"]
              }
            }
          },
          required: ["testCases"]
        }
      }
    ],
    tool_choice: { type: "tool", name: "submit_test_cases" },
    messages: [{ role: "user", content: prompt }]
  };

  const res = await fetch(ANTHROPIC_API, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": key,
      "anthropic-version": ANTHROPIC_VERSION,
      "anthropic-dangerous-direct-browser-access": "true"
    },
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Anthropic HTTP ${res.status}: ${text.slice(0, 400)}`);
  }
  const json = await res.json();
  const toolUse = (json.content || []).find((b) => b.type === "tool_use");
  if (!toolUse) throw new Error("Claude did not return a tool_use result.");
  return toolUse.input;
}

function buildPrompt(issue, pr, existingTitles) {
  const parts = [];
  parts.push(`# Linear ticket: ${issue.identifier}`);
  parts.push(`Title: ${issue.title}`);
  parts.push(`Team: ${issue.team?.name || "-"}`);
  if (issue.project?.name) parts.push(`Project: ${issue.project.name}`);
  parts.push("");
  parts.push("## Ticket description");
  parts.push(issue.description || "(no description)");
  parts.push("");

  if (existingTitles.length) {
    parts.push("## Existing sub-issues (do NOT duplicate these)");
    existingTitles.forEach((t) => parts.push(`- ${t}`));
    parts.push("");
  }

  if (pr) {
    parts.push(`## Linked GitHub PR: ${pr.url}`);
    parts.push(`PR title: ${pr.title}`);
    parts.push(`Branches: ${pr.head} → ${pr.base}   (status: ${pr.state})`);
    if (pr.body) {
      parts.push("");
      parts.push("### PR description");
      parts.push(pr.body);
    }
    parts.push("");
    parts.push("### PR file changes");
    for (const f of pr.files) {
      parts.push(`#### ${f.filename} (${f.status}, +${f.additions}/-${f.deletions})`);
      if (f.patch) {
        parts.push("```diff");
        parts.push(f.patch);
        parts.push("```");
      }
    }
  } else {
    parts.push("## Linked GitHub PR");
    parts.push("No linked PR found. Base test cases on the ticket description and acceptance criteria.");
  }

  parts.push("");
  parts.push("## Task");
  parts.push(
    "Draft a set of QA test cases for this change. Return them via the submit_test_cases tool. " +
    "Each test case is a single focused scenario. Cover happy paths, edge cases, errors, permission variants, " +
    "and regression risk. Use the exact description template: '## Steps' with numbered terse steps, then " +
    "'## Expected behavior' with bullet points. No pass/fail language. Keep each description under ~15 lines."
  );
  return parts.join("\n");
}
