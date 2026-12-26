import { createServer } from "node:http";
import { z } from "zod";

const profiles = new Map([
  [
    "google/gemini-3.8-flash-20260902",
    {
      tag: "google-ai-studio",
      provider: "Google AI Studio",
      tool: "google_search",
      rate: "0.014",
      promptRate: "0.00000075",
      completionRate: "0.00000375",
    },
  ],
  [
    "openai/gpt-6.1-terra-20261026",
    {
      tag: "openai",
      provider: "OpenAI",
      tool: "web_search",
      rate: "0.01",
      promptRate: "0.000001",
      completionRate: "0.000005",
    },
  ],
]);

const routerRequest = z.object({
  model: z.string(),
  provider: z.object({
    only: z.array(z.string()),
    allow_fallbacks: z.boolean(),
  }),
  input: z.array(z.object({ role: z.string().optional() })),
  tools: z.array(z.unknown()).optional(),
});
const dataforseoRequest = z.tuple([z.object({ keyword: z.string() })]);
let collectionCalls = 0;
const routerUsage = { quotes: 0, turns: 0 };

createServer(async (req, res) => {
  function json(data: unknown, statusCode = 200) {
    res.writeHead(statusCode, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
  }

  const path = req.url ?? "";
  if (path === "/health") return json({ ready: true });
  if (path === "/router-usage") return json(routerUsage);
  if (path === "/usage") return json(collectionCalls);
  if (
    path === "/v3/backlinks/referring_domains/live" ||
    path === "/v3/backlinks/backlinks/live"
  )
    return json({
      status_code: 20000,
      tasks: [
        {
          status_code: 20000,
          path: path.split("/").slice(1),
          cost: 0,
          result: [],
        },
      ],
    });
  const catalog = path.match(/^\/api\/v1\/models\/(.+)\/endpoints$/);
  if (catalog) {
    routerUsage.quotes++;
    const model = catalog[1];
    const profile = profiles.get(model);
    if (!profile) return json({}, 404);
    return json({
      data: {
        endpoints: [
          {
            tag: profile.tag,
            name: `${profile.provider} | ${model}`,
            provider_name: profile.provider,
            status: 0,
            native_tools: { "openrouter:web_search": { type: profile.tool } },
            pricing: {
              prompt: profile.promptRate,
              completion: profile.completionRate,
              web_search: profile.rate,
              request: "0",
            },
          },
        ],
      },
    });
  }

  if (req.method === "POST") collectionCalls++;
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const parsed: unknown = raw ? JSON.parse(raw) : null;
  if (path === "/api/v1/responses") {
    routerUsage.turns++;
    const request = routerRequest.safeParse(parsed);
    if (!request.success) return json({}, 400);
    const body = request.data;
    const profile = profiles.get(body.model);
    if (
      !profile ||
      body.provider?.only?.length !== 1 ||
      body.provider.only[0] !== profile.tag ||
      body.provider.allow_fallbacks
    )
      return json({ message: "Expected the pinned provider route" }, 400);
    const previous = body.input.find(({ role }) => role === "assistant");
    const text = previous
      ? `Explanation from ${profile.provider}.`
      : `First answer from ${profile.provider}.`;
    const searched = !previous;
    if (searched !== (body.tools?.length === 1))
      return json({ message: "Only the first turn may search" }, 400);
    return json({
      id: `gen-fixture-${profile.tag}-${searched ? "first" : "second"}`,
      model: body.model,
      provider: profile.provider,
      status: "completed",
      output: [
        ...(searched ? [{ type: "web_search_call", status: "completed" }] : []),
        {
          type: "message",
          role: "assistant",
          content: [
            {
              type: "output_text",
              text,
              annotations: searched
                ? [
                    {
                      type: "url_citation",
                      url: "https://provider-evidence.example/guide",
                      title: "Evidence",
                    },
                    {
                      type: "url_citation",
                      url: "https://provider-evidence.example/consulted",
                      title: "Consulted only",
                      uncited: true,
                    },
                  ]
                : [],
            },
          ],
        },
      ],
      usage: { cost: searched ? 0.008 : 0.00571875 },
    });
  }
  if (path.endsWith("/live/advanced")) {
    const taskRequest = dataforseoRequest.safeParse(parsed);
    if (!taskRequest.success) return json({}, 400);
    const [task] = taskRequest.data;
    const markdown = path.endsWith("/google/ai_mode/live/advanced")
      ? [
          "Freeletics[Freeletics](https://www.freeletics.com/) ** (Pro):** [Inicio del resaltado] ofrece planes de entrenamiento [Fin del resaltado]",
          "",
          "| App | Nivel | Equipo | Precio |",
          "|---|---|---|---|",
          "| Básica | Inicial | Ninguno | 2 € |",
          "| **HIIT | Down Dog** | Medio | Esterilla | Gratis |",
        ].join("\n")
      : `Web answer for ${task.keyword}.`;
    return json({
      status_code: 20000,
      tasks: [
        {
          status_code: 20000,
          cost: 0.004,
          result: [
            {
              markdown,
              sources: [{ url: "https://web-evidence.example/cited" }],
              search_results: [
                { url: "https://web-evidence.example/retrieved" },
              ],
              fan_out_queries: ["Example derived search"],
              items: [{ type: "ai_overview", markdown, references: [] }],
            },
          ],
        },
      ],
    });
  }
  return json({ path }, 404);
}).listen(3113, "127.0.0.1");
