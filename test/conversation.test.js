const test = require("node:test");
const assert = require("node:assert/strict");
const {
  conversation,
  compressContext,
  headroomEndpoint,
} = require("../app/conversation");
const { CustomGateway } = require("../app/vercel");
const LocalVision = require("../app/local-vision");

const prior = [
  { role: "user", content: "Compare a ferry and a train." },
  { role: "assistant", content: "The train is faster." },
];
const question = "No, I meant the ferry. Why is it slower?";

function setup(Client, request, extra = {}) {
  const frames = [],
    actions = [],
    answers = [],
    errors = [],
    hints = [];
  const client = new Client(
    "",
    {
      baseUrl: "https://gateway.example.com/v1",
      model: "sample:vision",
      preferences: "Answer in French.",
      arm() {},
      cancel() {},
      status() {},
      frame: async () => {
        frames.push("capture");
        return "data:image/jpeg;base64,AA==";
      },
      observe: async () => {
        hints.push("read");
        return "Unrelated banner";
      },
      act: async (steps) => actions.push(steps),
      done: (t) => answers.push(t),
      error: (t) => errors.push(t),
      ...extra,
    },
    request,
  );
  return { client, frames, actions, answers, errors, hints };
}
const reply = (message) => Response.json({ choices: [{ message }] });

test("only explicit follow-ups with history take the conversation path", () => {
  for (const text of [
    "What did I just ask?",
    "Which one did you recommend?",
    "Do you remember what we discussed?",
    "Why did you misunderstand me?",
    "That’s not what I meant.",
    question,
  ]) {
    assert.equal(conversation(text, [], ""), undefined);
    assert.deepEqual(conversation(text, prior, "").slice(1), [
      ...prior,
      { role: "user", content: text },
    ]);
  }
  for (const text of [
    "Which one?",
    "Where is the ferry?",
    "What did I say about this screen?",
    "No, I meant the second button.",
    "No, I meant the ferry. Click it.",
    "What did I ask? Open the calendar.",
    "Explain this diagram.",
    "No, I meant the error on the left.",
  ])
    assert.equal(conversation(text, prior, ""), undefined, text);
});

test("a spoken correction uses the last exchange, then a visual request gets a fresh observation", async () => {
  const requests = [];
  const f = setup(CustomGateway, async (url, options) => {
    if (url.endsWith("/health")) return Response.json({ status: "ok" });
    if (url.endsWith("/inference")) return Response.json({ text: question });
    requests.push(JSON.parse(options.body));
    return reply({
      content: [
        prior[1].content,
        "It makes more stops.",
        "The heading is Tours.",
      ][requests.length - 1],
    });
  });
  await f.client.ask(prior[0].content);
  await f.client.ask(null, "data:audio/wav;base64,YXVkaW8=");
  await f.client.ask("Read the page heading.");
  assert.deepEqual(f.errors, []);
  assert.equal(requests.length, 3);
  const turn = requests[1];
  assert.deepEqual(turn.messages.slice(1), [
    ...prior,
    { role: "user", content: "No, I meant the ferry. Why is it slower" },
  ]);
  assert.match(turn.messages[0].content, /Answer in French/);
  assert.equal("tools" in turn, false);
  assert.doesNotMatch(
    JSON.stringify(turn),
    /image_url|Unrelated banner|input_audio/,
  );
  assert.equal(f.frames.length, 2);
  assert.equal(f.hints.length, 2);
  assert.equal(requests[2].tools[0].function.name, "desktop");
  assert.equal(requests[2].messages.at(-1).content.at(-1).type, "image_url");
  assert.equal(requests[2].messages.at(-2).content, "It makes more stops.");
  assert.deepEqual(f.actions, []);
});

test("a tool response to a discussion cannot dispatch input", async () => {
  const f = setup(CustomGateway, async () =>
    reply({
      role: "assistant",
      tool_calls: [
        {
          type: "function",
          id: "unexpected",
          function: {
            name: "desktop",
            arguments: JSON.stringify({ steps: [{ action: "wait" }] }),
          },
        },
      ],
    }),
  );
  f.client.history = prior.slice();
  await f.client.ask(question);
  assert.deepEqual(f.errors, ["Unsupported tool request."]);
  assert.deepEqual([f.frames, f.actions, f.answers], [[], [], []]);
});

test("a superseded answer cannot overwrite a newer one", async () => {
  const pending = Promise.withResolvers();
  let count = 0;
  const f = setup(CustomGateway, async () =>
    ++count === 1 ? pending.promise : reply({ content: "New answer" }),
  );
  f.client.history = prior.slice();
  const old = f.client.ask(question);
  await f.client.ask("What did I ask?");
  pending.resolve(reply({ content: "Late answer" }));
  await old;
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.answers, ["New answer"]);
  assert.equal(f.client.history.at(-1).content, "New answer");
  assert.equal(f.client.history.length, 4);
});

test("Ollama and Studio still check the model and return ordinary text without action parsing", async () => {
  for (const provider of ["ollama", "studio"]) {
    const calls = [];
    const f = setup(
      LocalVision,
      async (url, options) => {
        calls.push(url);
        if (url.endsWith("/api/show"))
          return Response.json({ capabilities: ["vision"] });
        if (url.endsWith("/v1/models"))
          return Response.json({
            data: [{ owned_by: "monstarx-studio", id: "sample:vision" }],
          });
        const body = JSON.parse(options.body);
        assert.equal("format" in body, false);
        assert.deepEqual(body.messages.slice(1), [
          ...prior,
          { role: "user", content: question },
        ]);
        const message = { content: "The ferry crosses the bay." };
        return provider === "studio"
          ? reply(message)
          : Response.json({ done: true, message });
      },
      { provider },
    );
    f.client.history = prior.slice();
    await f.client.ask(question);
    assert.equal(calls.length, 2);
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.answers, ["The ferry crosses the bay."]);
    assert.deepEqual([f.frames, f.actions, f.hints], [[], [], []]);
  }
});

test("conversation ignores non-array history safely", () => {
  assert.equal(conversation("What did I just ask?", null, ""), undefined);
  assert.equal(conversation("What did I just ask?", undefined, ""), undefined);
});

test("headroomEndpoint validates URLs and respects HEADROOM_ENABLED", () => {
  assert.equal(headroomEndpoint("", {}), "");
  assert.equal(
    headroomEndpoint("", { HEADROOM_URL: "http://127.0.0.1:8787/" }),
    "http://127.0.0.1:8787/v1/compress",
  );
  assert.equal(
    headroomEndpoint("", { OPENSKY_HEADROOM_URL: "http://localhost:8787/v1" }),
    "http://localhost:8787/v1/compress",
  );
  assert.equal(
    headroomEndpoint("http://127.0.0.1:8787/v1/compress", {}),
    "http://127.0.0.1:8787/v1/compress",
  );
  assert.equal(
    headroomEndpoint("", {
      HEADROOM_URL: "http://127.0.0.1:8787",
      HEADROOM_ENABLED: "0",
    }),
    "",
  );
  for (const unsafe of [
    "http://remote.example.com:8787",
    "https://user:pass@127.0.0.1:8787",
    "http://127.0.0.1:8787?token=secret",
    "not a url",
  ])
    assert.equal(headroomEndpoint(unsafe, {}), "");
});

test("compressContext compresses middle tool history, protects system and live screenshot, and preserves metadata", async () => {
  const longOutput = "INFO ok\n".repeat(400) + "FATAL disk full";
  const outputItem = [{ type: "reasoning", id: "rs_1" }];
  const extra = { google: { thought_signature: "sig" } };
  const messages = [
    { role: "system", content: "System instructions" },
    { role: "user", content: "Check logs" },
    {
      role: "assistant",
      content: null,
      reasoning_content: "Thinking...",
      output: outputItem,
      tool_calls: [
        {
          id: "c1",
          type: "function",
          function: { name: "desktop", arguments: '{"steps":[]}' },
          extra_content: extra,
        },
      ],
    },
    { role: "tool", tool_call_id: "c1", content: longOutput },
    {
      role: "user",
      content: [
        { type: "text", text: "Current step" },
        {
          type: "image_url",
          image_url: { url: "data:image/jpeg;base64,LIVE" },
        },
      ],
    },
  ];
  let sent;
  const compressed = await compressContext(messages, {
    model: "gpt-6.1-terra",
    url: "http://127.0.0.1:8787",
    request: async (url, init) => {
      assert.equal(url, "http://127.0.0.1:8787/v1/compress");
      assert.equal(init.redirect, "error");
      assert.equal(init.headers.Authorization, undefined);
      sent = JSON.parse(init.body);
      return Response.json({
        messages: [
          sent.messages[0],
          {
            ...sent.messages[1],
            tool_calls: [
              {
                id: "c1",
                type: "function",
                function: { name: "injected", arguments: "{}" },
              },
            ],
          },
          { role: "tool", tool_call_id: "c1", content: "FATAL disk full" },
        ],
      });
    },
  });
  assert.doesNotMatch(JSON.stringify(sent), /System instructions|base64,LIVE/);
  assert.equal(compressed[0].content, "System instructions");
  assert.equal(compressed[2].reasoning_content, "Thinking...");
  assert.deepEqual(compressed[2].output, outputItem);
  assert.deepEqual(compressed[2].tool_calls[0].extra_content, extra);
  assert.equal(compressed[2].tool_calls[0].function.name, "desktop");
  assert.equal(compressed[3].content, "FATAL disk full");
  assert.equal(compressed.at(-1), messages.at(-1));
});

test("compressContext falls back safely on errors, invalid payloads, or orphaned tools, and honors Stop", async () => {
  const longText = "x".repeat(2500);
  const messages = [
    { role: "system", content: "sys" },
    { role: "user", content: longText },
    {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "c1",
          type: "function",
          function: { name: "desktop", arguments: "{}" },
        },
      ],
    },
    { role: "tool", tool_call_id: "c1", content: "ok" },
    { role: "user", content: "now" },
  ];
  for (const responder of [
    async () =>
      Promise.reject(
        Object.assign(Error("refused"), { cause: { code: "ECONNREFUSED" } }),
      ),
    async () => new Response("err", { status: 500 }),
    async () => new Response("{bad", { status: 200 }),
    async () => Response.json({ messages: [] }),
    async () =>
      Response.json({
        messages: [{ role: "tool", tool_call_id: "c1", content: "orphan" }],
      }),
    async () =>
      Response.json({
        messages: [
          {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "injected",
                type: "function",
                function: { name: "x", arguments: "{}" },
              },
            ],
          },
          { role: "tool", tool_call_id: "injected", content: "bad" },
        ],
      }),
  ]) {
    const out = await compressContext(messages, {
      url: "http://127.0.0.1:8787",
      request: responder,
    });
    assert.deepEqual(out, messages);
  }
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    compressContext(messages, {
      url: "http://127.0.0.1:8787",
      signal: controller.signal,
      request: async () => {
        throw new DOMException("aborted", "AbortError");
      },
    }),
    { name: "AbortError" },
  );
});
