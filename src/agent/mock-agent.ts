import type { Agent, AgentContext, AgentResult } from "../types.js";
import { normalizeGenerationMetadata } from "../releases/generation-metadata.js";
import { WorkspaceTools } from "./tools.js";

export class MockAgent implements Agent {
  async edit(
    workspace: string,
    prompt: string,
    _context: AgentContext,
  ): Promise<AgentResult> {
    const tools = new WorkspaceTools(workspace);

    if (prompt.toLowerCase().includes("[break]")) {
      await tools.writeText(
        "src/main.js",
        'import "./style.css";\nconst deliberatelyBroken = ;\n',
      );
      return {
        summary: "Wrote an intentionally invalid frontend for failure-path verification.",
        model: "mock/local",
        metadata: normalizeGenerationMetadata(prompt, {
          title: prompt,
          category: prompt.toLowerCase().includes("game") ? "game" : "website",
        }),
      };
    }

    const promptLiteral = JSON.stringify(prompt);
    await tools.writeText(
      "src/main.js",
      `import "./style.css";

const prompt = ${promptLiteral};

document.querySelector("#app").innerHTML = \`
  <main class="generated">
    <div class="orb orb-one"></div>
    <div class="orb orb-two"></div>
    <section class="card">
      <p class="label">The latest visitor asked</p>
      <h1>\${prompt.replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</h1>
      <p class="caption">This release was produced by the offline demonstration agent.</p>
    </section>
  </main>
\`;
`,
    );
    await tools.writeText(
      "src/style.css",
      `@import url("https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;600;700&family=Newsreader:opsz,wght@6..72,500&display=swap");
:root{font-family:"DM Sans",sans-serif;color:#f7f3ea;background:#171b19;font-synthesis:none}*{box-sizing:border-box}body{margin:0;min-width:320px;min-height:100vh}.generated{position:relative;min-height:100vh;display:grid;place-items:center;overflow:hidden;padding:4rem 1.5rem 10rem;background:radial-gradient(circle at 50% 0,#34443d 0,transparent 42%),#171b19}.card{position:relative;z-index:1;width:min(54rem,100%);padding:clamp(2rem,6vw,5rem);border:1px solid rgba(255,255,255,.13);border-radius:2rem;background:rgba(28,34,31,.72);box-shadow:0 32px 90px rgba(0,0,0,.35);backdrop-filter:blur(22px)}.label{margin:0 0 1.2rem;text-transform:uppercase;letter-spacing:.18em;font-size:.72rem;font-weight:700;color:#e5a97c}h1{margin:0;font:500 clamp(2.8rem,7vw,6rem)/.95 "Newsreader",serif;letter-spacing:-.04em;text-wrap:balance}.caption{margin:2rem 0 0;max-width:34rem;color:#aab7b0;line-height:1.6}.orb{position:absolute;border-radius:50%;filter:blur(4px);opacity:.55}.orb-one{width:26rem;height:26rem;left:-9rem;top:8%;background:#ba623b}.orb-two{width:34rem;height:34rem;right:-14rem;bottom:-8rem;background:#2e7563}@media(max-width:640px){.card{border-radius:1.4rem;padding:2rem}.generated{align-items:start;padding-top:5rem}}
`,
    );

    return {
      summary: "Published the prompt as a polished offline demonstration page.",
      model: "mock/local",
      metadata: normalizeGenerationMetadata(prompt, {
        title: prompt,
        category: prompt.toLowerCase().includes("game") ? "game" : "website",
      }),
    };
  }
}
