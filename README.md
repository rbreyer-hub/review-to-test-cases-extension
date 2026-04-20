# Review → Test Cases (Chrome extension)

A Chrome extension that turns a Linear ticket into a set of QA test case sub-issues.

## What it does

1. You open the extension popup (or navigate to a Linear ticket first — the URL is auto-detected).
2. Enter the ticket URL/ID and your name (QA Assignee).
3. Click **Generate test cases**.
4. The extension:
   - Fetches the Linear ticket and its sub-issues
   - Finds the linked GitHub PR from attachments or description
   - Fetches the PR diff and metadata
   - Asks Claude to draft detailed-but-succinct test cases (happy path / edge / error / permissions / regression)
5. You review the draft in-popup, edit titles/bodies, uncheck any you don't want.
6. Click **Create sub-issues** — the extension creates each as a Linear sub-issue of the ticket with:
   - Label `Test Case` (created on the team if missing)
   - State `Todo`
   - Assignee = the name you entered
   - Description using `## Steps` + `## Expected behavior` only (no pass/fail)

## Install (unpacked)

1. Open `chrome://extensions`
2. Enable **Developer mode** (top-right)
3. Click **Load unpacked**
4. Select the `review-to-test-cases-extension` folder

## Configure

Open the extension's **Settings** (link in the popup, or right-click icon → Options):

- **Linear API key** — from https://linear.app/settings/api (personal API key)
- **GitHub token** — required only for private-repo PRs (fine-grained PAT with pull request read access)
- **Anthropic API key** — from https://console.anthropic.com/settings/keys
- **Claude model** — defaults to `claude-opus-4-7`
- **Default QA Assignee** — pre-fills the name field

Keys are stored in `chrome.storage.local` and sent directly to each provider from your browser. Nothing is proxied.

## Usage

From a Linear ticket page, click the extension icon → the URL is already filled in → confirm your name → **Generate test cases** → review → **Create sub-issues**.

Or from anywhere: click the icon → paste a ticket ID like `ENG-1234` or the Linear URL → proceed.

## Required permissions

- `storage` — to remember your API keys and default name
- `activeTab` — to auto-detect the ticket URL from the current tab
- Host access to `linear.app`, `api.linear.app`, `api.github.com`, `api.anthropic.com`

No other data is collected.

## Files

- `manifest.json` — MV3 manifest
- `popup.html` / `popup.css` / `popup.js` — popup UI
- `options.html` / `options.js` — settings page
- `background.js` — service worker orchestrating the Linear / GitHub / Anthropic calls

## Troubleshooting

- **"Could not parse a Linear ticket ID"** — paste either the full Linear URL or a bare ID like `ENG-1234`.
- **"Could not find a Linear user matching ..."** — the name you entered doesn't match any active user on your Linear workspace. Try their full name or email.
- **GitHub PR not fetched** — if the repo is private, set a GitHub token in Settings.
- **Anthropic 401 / CORS** — the extension sends the `anthropic-dangerous-direct-browser-access` header; your API key must be valid and the model name must be current.
