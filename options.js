const fields = ["linearKey", "githubKey", "anthropicKey", "model", "defaultAssignee"];

async function load() {
  const cfg = await chrome.storage.local.get(fields);
  for (const f of fields) {
    if (cfg[f] !== undefined) document.getElementById(f).value = cfg[f];
  }
}

async function save() {
  const values = {};
  for (const f of fields) values[f] = document.getElementById(f).value.trim();
  if (!values.model) values.model = "claude-opus-4-7";
  await chrome.storage.local.set(values);
  const s = document.getElementById("status");
  s.textContent = "Saved.";
  s.classList.remove("hidden");
  setTimeout(() => s.classList.add("hidden"), 1500);
}

document.getElementById("saveBtn").addEventListener("click", save);
load();
