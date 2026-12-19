# github-publish

Publish a local directory to GitHub with the GitHub Git Data API — no local git required.
Creates the repository on first run (private by default), then commits all project files.

```powershell
$env:GH_TOKEN = "ghp_..."
node publish-repo.mjs --dir "C:\path\to\project" --repo my-project --desc "one line" [--public]
```

- Token: `GH_TOKEN`, or `GITHUB_PUBLISH_TOKEN_FILE` pointing to a file containing a `ghp_*` token.
- Owner: `--owner`, `GH_OWNER`, or resolved from `GET /user`.
- Auto-skips `.git`, `node_modules`, `runtime`, `bin`, `obj`, `__pycache__`, `.venv`, `venv`,
  `.log/.tmp/.pid/.dll/.exe/.pdb`, `.env*`, secrets files, `*.pem/.key/.pfx`, and files > 40 MB.
- Existing repos receive an appended commit; remote deletions are not synced.

## License

MIT
