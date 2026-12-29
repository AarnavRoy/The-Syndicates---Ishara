const { normalizeBaseUrl } = require("./gateway-url");

// A new desktop frame can drown out a correction to the previous answer.
// Recognize only explicit conversation cues. An ambiguous follow-up, a visual
// question or a request to act still goes through the normal desktop path.
const followUps = [
  /^(?:what|which (?:one|option|name)) did (?:i|you|we) (?:just |originally )?(?:say|ask|mean|mention|choose|pick|recommend|call|decide|discuss)\b/,
  /^what (?:was|were) (?:my|your|our) (?:last|previous|original|first) (?:answer|question|message|choice)\b/,
  /^(?:what were we (?:talking about|discussing)|do you remember what (?:i|we) (?:said|asked|discussed))\b/,
  /^(?:can you )?(?:repeat|rephrase|explain|summarize) (?:that answer|your (?:last |previous )?(?:answer|reply)|our conversation)\b/,
  /^(?:(?:no|actually|sorry)[, ]+)?(?:i (?:meant|was (?:asking|talking) about|had that backwards)|that(?:'s| is) not what i (?:meant|asked)|you misunderstood (?:me|my question))\b/,
  /^why (?:did you |do you (?:keep )?)(?:misunderstand|misread) (?:me|my question)\b/,
];
const visual =
  /\b(?:screen|screenshot|display|visible|selected|highlighted|window|tab|page|link|button|dialog|menu|field|panel|cursor|icon|sidebar|error|heading|document|image|on the (?:left|right))\b/;
const action =
  /\b(?:click|press|select|open|close|launch|switch|scroll|type|copy|paste|move|drag|search|show|point|read|send|save|delete|run|play|do it|do that|try again|go to|bring up|navigate|take me|fill in)\b/;

function conversation(text, history, preferences) {
  if (typeof text !== "string" || !Array.isArray(history) || !history.length)
    return;
  const question = text
    .trim()
    .toLowerCase()
    .replaceAll("’", "'")
    .replace(/\s+/g, " ");
  if (
    visual.test(question) ||
    action.test(question) ||
    !followUps.some((pattern) => pattern.test(question))
  )
    return;
  return [
    {
      role: "system",
      content: [
        "Answer briefly from the conversation. Use the user's latest correction to resolve references, even if it contradicts an earlier answer. If the conversation does not say, ask for clarification. No current screen or desktop actions are available for this reply.",
        preferences,
      ]
        .filter(Boolean)
        .join("\n"),
    },
    ...history,
    { role: "user", content: text },
  ];
}

// Optional Headroom proxy context compression. Never sends provider credentials
// or the live screenshot; falls back immediately to the original messages.
const headroomCooldown = new Map();
const cooldownMs = 10000;

function headroomEndpoint(configured, env = process.env) {
  const flag = String(env.HEADROOM_ENABLED ?? "").toLowerCase();
  if (flag === "0" || flag === "false") return "";
  const raw =
    typeof configured === "string" && configured.trim()
      ? configured
      : env.HEADROOM_URL || env.OPENSKY_HEADROOM_URL || "";
  if (!raw || !raw.trim()) return "";
  try {
    const root = normalizeBaseUrl(raw);
    if (root.endsWith("/compress")) return root;
    if (root.endsWith("/v1")) return root + "/compress";
    return root + "/v1/compress";
  } catch {
    return "";
  }
}

function messageChars(messages) {
  let total = 0;
  for (const m of messages) {
    if (!m) continue;
    if (typeof m.content === "string") total += m.content.length;
    else if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (typeof part?.text === "string") total += part.text.length;
      }
    }
    if (Array.isArray(m.tool_calls)) {
      for (const c of m.tool_calls) {
        if (typeof c?.function?.arguments === "string")
          total += c.function.arguments.length;
      }
    }
  }
  return total;
}

function sanitizeForHeadroom(message) {
  const { role, content, tool_calls, tool_call_id, name } = message;
  const clean = { role };
  if (typeof name === "string") clean.name = name;
  if (typeof tool_call_id === "string") clean.tool_call_id = tool_call_id;
  if (Array.isArray(tool_calls)) {
    clean.tool_calls = tool_calls.map((c) => ({
      id: c.id,
      type: c.type || "function",
      function: {
        name: c.function?.name || "",
        arguments: c.function?.arguments || "",
      },
    }));
  }
  if (typeof content === "string" || content === null) {
    clean.content = content;
  } else if (Array.isArray(content)) {
    const texts = content
      .filter((p) => p?.type === "text" && typeof p.text === "string")
      .map((p) => p.text)
      .join("\n");
    clean.content = texts;
  }
  return clean;
}

function validCompressed(messages, original) {
  const allowedIds = new Set(
    original.flatMap((m) =>
      Array.isArray(m?.tool_calls) ? m.tool_calls.map((c) => c?.id) : [],
    ),
  );
  const open = new Set();
  for (const m of messages) {
    if (
      !m ||
      typeof m !== "object" ||
      !["system", "user", "assistant", "tool"].includes(m.role)
    )
      return false;
    if (
      m.content !== undefined &&
      m.content !== null &&
      typeof m.content !== "string" &&
      !Array.isArray(m.content)
    )
      return false;
    if (m.role === "assistant" && Array.isArray(m.tool_calls)) {
      for (const c of m.tool_calls) {
        if (typeof c?.id !== "string" || !c.id || !allowedIds.has(c.id))
          return false;
        open.add(c.id);
      }
    } else if (m.role === "tool") {
      if (typeof m.tool_call_id !== "string" || !open.has(m.tool_call_id))
        return false;
      open.delete(m.tool_call_id);
    }
  }
  return open.size === 0;
}

function restoreMetadata(compressed, original) {
  const byToolIds = new Map();
  for (const orig of original) {
    if (orig?.role === "assistant" && Array.isArray(orig.tool_calls)) {
      const key = orig.tool_calls.map((c) => c.id).join(",");
      if (key) byToolIds.set(key, orig);
    }
  }
  const sameLength = compressed.length === original.length;
  return compressed.map((msg, idx) => {
    if (msg.role !== "assistant") return msg;
    const key = Array.isArray(msg.tool_calls)
      ? msg.tool_calls.map((c) => c.id).join(",")
      : "";
    const source =
      (key && byToolIds.get(key)) ||
      (sameLength &&
      original[idx]?.role === "assistant" &&
      !key &&
      !original[idx]?.tool_calls
        ? original[idx]
        : null);
    if (!source) return msg;
    const merged = { ...msg };
    if (source.output !== undefined) merged.output = source.output;
    if (source.reasoning_content !== undefined)
      merged.reasoning_content = source.reasoning_content;
    if (source.reasoning_details !== undefined)
      merged.reasoning_details = source.reasoning_details;
    if (Array.isArray(source.tool_calls)) merged.tool_calls = source.tool_calls;
    return merged;
  });
}

function headroomPlan(
  messages,
  { url, env = process.env, minMessages = 4, minChars = 2000 } = {},
) {
  if (!Array.isArray(messages) || messages.length < minMessages) return null;
  const endpoint = headroomEndpoint(url, env);
  if (!endpoint) return null;
  let headEnd = 0;
  while (headEnd < messages.length && messages[headEnd]?.role === "system")
    headEnd++;
  const tailStart =
    messages.at(-1)?.role === "user" ? messages.length - 1 : messages.length;
  const middle = messages.slice(headEnd, tailStart);
  if (middle.length < 2 || messageChars(middle) < minChars) return null;
  return { endpoint, headEnd, tailStart, middle };
}

async function compressContext(
  messages,
  {
    model,
    url,
    request = fetch,
    signal,
    env = process.env,
    timeoutMs = 1500,
    minMessages = 4,
    minChars = 2000,
  } = {},
) {
  const plan = headroomPlan(messages, { url, env, minMessages, minChars });
  if (!plan) return messages;
  const { endpoint, headEnd, tailStart, middle } = plan;
  if (request === fetch) {
    const until = headroomCooldown.get(endpoint);
    if (until && Date.now() < until) return messages;
  }

  const sanitized = middle.map(sanitizeForHeadroom);
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response;
  try {
    response = await request(endpoint, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      signal: combined,
      body: JSON.stringify({
        ...(model ? { model } : {}),
        messages: sanitized,
      }),
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (
      request === fetch &&
      ["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT"].includes(error?.cause?.code)
    )
      headroomCooldown.set(endpoint, Date.now() + cooldownMs);
    return messages;
  }
  signal?.throwIfAborted();
  if (!response?.ok) {
    response?.body?.cancel?.().catch(() => {});
    return messages;
  }
  let data;
  try {
    data = await response.json();
  } catch {
    signal?.throwIfAborted();
    return messages;
  }
  signal?.throwIfAborted();
  const compressed = data?.messages;
  if (!Array.isArray(compressed) || !compressed.length) return messages;
  if (!validCompressed(compressed, middle)) return messages;
  if (request === fetch) headroomCooldown.delete(endpoint);
  return [
    ...messages.slice(0, headEnd),
    ...restoreMetadata(compressed, middle),
    ...messages.slice(tailStart),
  ];
}

module.exports = {
  conversation,
  compressContext,
  headroomEndpoint,
  headroomPlan,
};
