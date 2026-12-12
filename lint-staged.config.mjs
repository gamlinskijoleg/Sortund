// Runs on staged files from the husky pre-commit hook.
//
// Python tools come from the AI worker's locked environment (`uv run`), never from PATH, so the
// hook, CI and editors use the same versions. Black looks for its settings from the common folder
// of all files it gets; a commit touching both apps/ai-worker and ops (or .github/scripts) would start
// from the repo root and fall back to Black's defaults, so each Python project uses its own config.
import path from "node:path";

const PYTHON_PROJECTS = ["apps/ai-worker", "ops", ".github/scripts"];
const UV = "uv run --project apps/ai-worker";

const quote = (file) => JSON.stringify(file);

function projectOf(file) {
    const rel = path.relative(process.cwd(), file).split(path.sep).join("/");
    return PYTHON_PROJECTS.find((dir) => rel === dir || rel.startsWith(`${dir}/`));
}

function python(files) {
    const byProject = new Map();
    for (const file of files) {
        const project = projectOf(file);
        if (!project) throw new Error(`lint-staged: ${file} is outside the Python projects`);
        byProject.set(project, [...(byProject.get(project) ?? []), file]);
    }
    return [...byProject].flatMap(([project, list]) => {
        const args = list.map(quote).join(" ");
        return [
            `${UV} ruff check --fix ${args}`,
            `${UV} black --config ${project}/pyproject.toml ${args}`,
        ];
    });
}

export default {
    "**/*.{js,mjs,ts,jsx,tsx,json,css,md}": "prettier --write",
    "**/*.py": python,
};
