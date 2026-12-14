// Runs on staged files from the husky pre-commit hook.
//
// ESLint runs from the folder of the app a file belongs to, so each app uses its own
// eslint.config.mjs (type-aware rules need its tsconfig); everything else uses the root config.
//
// Python tools come from the AI worker's locked environment (`uv run`), never from PATH, so the
// hook, CI and editors use the same versions. Black looks for its settings from the common folder
// of all files it gets; a commit touching both apps/ai-worker and ops (or .github/scripts) would start
// from the repo root and fall back to Black's defaults, so each Python project uses its own config.
import path from "node:path";

const ESLINT_PROJECTS = ["apps/frontend", "apps/backend"];
const PYTHON_PROJECTS = ["apps/ai-worker", "ops", ".github/scripts"];
const UV = "uv run --project apps/ai-worker";

const quote = (file) => JSON.stringify(file);

function projectOf(file, projects) {
    const rel = path.relative(process.cwd(), file).split(path.sep).join("/");
    return projects.find((dir) => rel === dir || rel.startsWith(`${dir}/`));
}

function groupBy(files, project) {
    const groups = new Map();
    for (const file of files) {
        const key = project(file);
        groups.set(key, [...(groups.get(key) ?? []), file]);
    }
    return [...groups].map(([key, list]) => [key, list.map(quote).join(" ")]);
}

function eslint(files) {
    const groups = groupBy(files, (file) => projectOf(file, ESLINT_PROJECTS) ?? ".");
    return groups.map(
        ([project, args]) =>
            `pnpm --dir ${project} exec eslint --fix --max-warnings 0 --no-warn-ignored ${args}`
    );
}

function python(files) {
    const groups = groupBy(files, (file) => {
        const project = projectOf(file, PYTHON_PROJECTS);
        if (!project) throw new Error(`lint-staged: ${file} is outside the Python projects`);
        return project;
    });
    return groups.flatMap(([project, args]) => [
        `${UV} ruff check --fix ${args}`,
        `${UV} black --config ${project}/pyproject.toml ${args}`,
    ]);
}

export default {
    // One glob per file type, so ESLint and Prettier never edit the same file at the same time.
    "**/*.{js,mjs,cjs,mts,ts,jsx,tsx}": [eslint, "prettier --write"],
    "**/*.{json,css,md,yml,yaml}": "prettier --write",
    "**/*.py": python,
};
