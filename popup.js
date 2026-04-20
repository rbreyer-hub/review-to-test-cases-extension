const $ = (id) => document.getElementById(id);

let currentDraft = null;
let currentContext = null;

async function init() {
  const cfg = await chrome.storage.local.get(["linearKey", "anthropicKey", "defaultAssignee"]);
  if (!cfg.linearKey || !cfg.anthropicKey) {
    $("needsConfig").classList.remove("hidden");
    $("main").classList.add("hidden");
  }
  if (cfg.defaultAssignee) $("assigneeInput").value = cfg.defaultAssignee;

  // Prefill ticket from active tab if it's a Linear URL
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.url && /linear\.app\/[^/]+\/issue\//.test(tab.url)) {
      $("ticketInput").value = tab.url;
    }
  } catch {}
}

function setStatus(msg, isError = false) {
  const el = $("status");
  el.textContent = msg;
  el.classList.toggle("hidden", !msg);
  el.classList.toggle("error", isError);
}

function renderDraft(draft) {
  const list = $("draftList");
  list.innerHTML = "";
  draft.testCases.forEach((tc, i) => {
    const wrap = document.createElement("div");
    wrap.className = "case";
    wrap.innerHTML = `
      <div class="case-head">
        <input type="checkbox" id="tc-${i}" checked />
        <input type="text" id="tc-title-${i}" value="" />
      </div>
      <textarea id="tc-body-${i}"></textarea>
    `;
    list.appendChild(wrap);
    $(`tc-title-${i}`).value = tc.title;
    $(`tc-body-${i}`).value = tc.description;
  });
  $("draft").classList.remove("hidden");
}

function collectDraft() {
  const out = [];
  const count = currentDraft.testCases.length;
  for (let i = 0; i < count; i++) {
    if (!$(`tc-${i}`).checked) continue;
    out.push({
      title: $(`tc-title-${i}`).value.trim(),
      description: $(`tc-body-${i}`).value.trim()
    });
  }
  return out;
}

async function generate() {
  const ticket = $("ticketInput").value.trim();
  const assignee = $("assigneeInput").value.trim();
  if (!ticket || !assignee) {
    setStatus("Ticket and QA Assignee name are required.", true);
    return;
  }
  $("generateBtn").disabled = true;
  $("draft").classList.add("hidden");
  $("results").classList.add("hidden");
  setStatus("Fetching Linear ticket…");

  try {
    const res = await chrome.runtime.sendMessage({
      type: "generate",
      ticket,
      assignee
    });
    if (!res.ok) throw new Error(res.error);
    currentDraft = res.draft;
    currentContext = res.context;
    setStatus(`Drafted ${res.draft.testCases.length} test cases for ${res.context.identifier}. Review below.`);
    renderDraft(res.draft);
  } catch (e) {
    setStatus("Error: " + e.message, true);
  } finally {
    $("generateBtn").disabled = false;
  }
}

async function create() {
  const selected = collectDraft();
  if (!selected.length) {
    setStatus("No test cases selected.", true);
    return;
  }
  $("createBtn").disabled = true;
  setStatus(`Creating ${selected.length} sub-issues…`);

  try {
    const res = await chrome.runtime.sendMessage({
      type: "create",
      context: currentContext,
      assignee: $("assigneeInput").value.trim(),
      testCases: selected
    });
    if (!res.ok) throw new Error(res.error);

    const ul = $("resultList");
    ul.innerHTML = "";
    res.created.forEach((c) => {
      const li = document.createElement("li");
      const a = document.createElement("a");
      a.href = c.url;
      a.target = "_blank";
      a.textContent = `${c.identifier} — ${c.title}`;
      li.appendChild(a);
      ul.appendChild(li);
    });
    $("results").classList.remove("hidden");
    setStatus(`Created ${res.created.length} test cases.`);
    $("draft").classList.add("hidden");
  } catch (e) {
    setStatus("Error: " + e.message, true);
  } finally {
    $("createBtn").disabled = false;
  }
}

$("openOptions").addEventListener("click", (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});
$("openOptions2")?.addEventListener("click", (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});
$("generateBtn").addEventListener("click", generate);
$("createBtn").addEventListener("click", create);
$("regenBtn").addEventListener("click", generate);

init();
