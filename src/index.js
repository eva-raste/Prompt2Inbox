import http from "node:http";
import { URL } from "node:url";
import fs from "node:fs";
import path from "node:path";

const env = loadEnv();
const port = Number(env.PORT || 3000);
const appBaseUrl = env.APP_BASE_URL || `http://localhost:${port}`;
const timezone = env.TIMEZONE || "Asia/Calcutta";
const sourceUrls = parseCsv(env.SOURCE_URLS);

let lastScheduledRunKey = "";

const server = http.createServer(async (req, res) => {
  try {
    const requestUrl = new URL(req.url || "/", appBaseUrl);

    if (req.method === "GET" && requestUrl.pathname === "/") {
      return sendJson(res, 200, {
        ok: true,
        message: "Daily Placement Boost server is running.",
        endpoints: {
          health: `${appBaseUrl}/health`,
          preview: `${appBaseUrl}/preview`,
          sendNow: `${appBaseUrl}/send-now`
        },
        config: {
          targetEmail: env.TARGET_EMAIL || "(missing TARGET_EMAIL)",
          dailySendTime: env.DAILY_SEND_TIME || "(missing DAILY_SEND_TIME)",
          timezone,
          sourceUrls
        }
      });
    }

    if (req.method === "GET" && requestUrl.pathname === "/health") {
      return sendJson(res, 200, { ok: true, uptimeSeconds: Math.round(process.uptime()) });
    }

    if (req.method === "GET" && requestUrl.pathname === "/preview") {
      const preview = await buildDailyEmail();
      return sendJson(res, 200, preview);
    }

    if (req.method === "GET" && requestUrl.pathname === "/send-now") {
      const targetEmail = requestUrl.searchParams.get("email")?.trim() || undefined;
      const result = await sendDailyEmail(targetEmail);
      return sendJson(res, 200, result);
    }

    sendJson(res, 404, { ok: false, error: "Not found" });
  } catch (error) {
    sendJson(res, 500, {
      ok: false,
      error: error instanceof Error ? error.message : "Unknown server error"
    });
  }
});

server.listen(port, () => {
  console.log(`Daily Placement Boost running at ${appBaseUrl}`);
  console.log(`Scheduled daily send time: ${env.DAILY_SEND_TIME || "not set"} (${timezone})`);
  logConfigurationWarnings();
  scheduleLoop();
});

function loadEnv() {
  const filePath = path.join(process.cwd(), ".env");
  const parsed = {};

  if (fs.existsSync(filePath)) {
    const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const separatorIndex = trimmed.indexOf("=");
      if (separatorIndex === -1) continue;
      const key = trimmed.slice(0, separatorIndex).trim();
      const value = trimmed.slice(separatorIndex + 1).trim();
      parsed[key] = stripWrappingQuotes(value);
    }
  }

  return { ...parsed, ...process.env };
}

function stripWrappingQuotes(value) {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function parseCsv(value) {
  return (value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload, null, 2));
}

function logConfigurationWarnings() {
  const warnings = [];

  if (env.RESEND_API_KEY && env.RESEND_API_KEY === env.OPENROUTER_API_KEY) {
    warnings.push(
      "RESEND_API_KEY matches OPENROUTER_API_KEY. These must be different keys from different services."
    );
  }

  if (env.RESEND_API_KEY && env.RESEND_API_KEY.startsWith("sk-or-v1-")) {
    warnings.push("RESEND_API_KEY looks like an OpenRouter key, not a Resend key.");
  }

  if (env.EMAIL_FROM && !/^[^<]+<[^@<>]+@[^@<>]+>$/.test(env.EMAIL_FROM)) {
    warnings.push(
      "EMAIL_FROM should look like 'Placement Coach <onboarding@resend.dev>' or use your verified Resend sender."
    );
  }

  if (warnings.length > 0) {
    console.warn("Configuration warnings:");
    for (const warning of warnings) {
      console.warn(`- ${warning}`);
    }
  }
}

function scheduleLoop() {
  runScheduleCheck();
  setInterval(runScheduleCheck, 30 * 1000);
}

async function runScheduleCheck() {
  if (!env.DAILY_SEND_TIME) return;

  const currentParts = getTimeParts(new Date(), timezone);
  const todayKey = `${currentParts.year}-${currentParts.month}-${currentParts.day}`;
  const targetTime = env.DAILY_SEND_TIME;
  const currentTime = `${currentParts.hour}:${currentParts.minute}`;

  if (currentTime === targetTime && lastScheduledRunKey !== todayKey) {
    lastScheduledRunKey = todayKey;
    try {
      const result = await sendDailyEmail();
      console.log("Scheduled email sent:", result.messageId || result.subject);
    } catch (error) {
      console.error("Scheduled email failed:", error);
    }
  }
}

function getTimeParts(date, zone) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });

  const parts = formatter.formatToParts(date);
  const lookup = Object.fromEntries(parts.map((part) => [part.type, part.value]));

  return {
    year: lookup.year,
    month: lookup.month,
    day: lookup.day,
    hour: lookup.hour,
    minute: lookup.minute
  };
}

async function buildDailyEmail() {
  const dayNumber = env.DAY_NUMBER || "1";
  const resources = getDailyResources(dayNumber);
  let email;

  if ((env.USE_DUMMY_EMAIL || "").toLowerCase() === "true") {
    email = buildDummyEmail();
  } else {
    const scrapedSources = await collectSourceNotes();
    const aiResult = await generateEmail(scrapedSources);

    email = {
      ok: true,
      subject: aiResult.subject,
      body: aiResult.body,
      sources: scrapedSources.map((item) => ({ url: item.url, title: item.title }))
    };
  }

  return {
    ...email,
    body: appendResourcePack(email.body, resources)
  };
}

function resolveTargetEmail() {
  const targetEmail = env.TARGET_EMAIL;

  if (!targetEmail) {
    throw new Error("Missing TARGET_EMAIL in .env");
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
    throw new Error(`Invalid target email: ${targetEmail}`);
  }

  return targetEmail;
}

function buildDummyEmail() {
  const dayNumber = env.DAY_NUMBER || "1";

  return {
    ok: true,
    subject: `Dummy Placement Test - Day ${dayNumber}`,
    body: [
      "This is a dummy test email from Daily Placement Boost.",
      "",
      "If you received this message, these parts are working:",
      "- The Node server is running",
      "- The schedule or manual trigger is firing",
      "- Resend email delivery is configured correctly",
      "",
      "Next step:",
      "- Set USE_DUMMY_EMAIL=false when you want real generated tips again."
    ].join("\n"),
    sources: []
  };
}

function getDailyResources(dayNumber) {
  const index = Math.max(Number(dayNumber || "1") - 1, 0);
  const dsaProblems = [
    "https://leetcode.com/problems/longest-consecutive-sequence/",
    "https://leetcode.com/problems/search-in-rotated-sorted-array/",
    "https://leetcode.com/problems/reorder-list/"
  ];
  const youtubeLinks = [
    "https://www.youtube.com/@NeetCodeIO",
    "https://www.youtube.com/@ByteByteGo",
    "https://www.youtube.com/@freecodecamp"
  ];
  const bytebytegoLinks = [
    "https://bytebytego.com/guides/system-design-blueprint-the-ultimate-guide/",
    "https://bytebytego.com/guides/how-to-ace-system-design-interviews-like-a-boss/",
    "https://bytebytego.com/guides/algorithms-you-should-know-before-taking-system-design-interviews/"
  ];
  const dailyDevLinks = [
    "https://daily.dev/blog",
    "https://app.daily.dev/posts/fastest-way-to-learn-data-structures-and-algorithms-nufisy6ee",
    "https://daily.dev/blog/daily-dev-and-roadmap-sh-official-partnership-announcement"
  ];
  const extraLinks = [
    "https://roadmap.sh/computer-science",
    "https://roadmap.sh/backend",
    "https://roadmap.sh/system-design"
  ];

  return {
    dsa: dsaProblems[index % dsaProblems.length],
    youtube: youtubeLinks[index % youtubeLinks.length],
    bytebytego: bytebytegoLinks[index % bytebytegoLinks.length],
    dailyDev: dailyDevLinks[index % dailyDevLinks.length],
    extra: extraLinks[index % extraLinks.length]
  };
}

function appendResourcePack(body, resources) {
  return [
    body.trim(),
    "",
    "6\uFE0F\u20E3 Resource Pack",
    `- DSA: ${resources.dsa}`,
    `- YouTube: ${resources.youtube}`,
    `- ByteByteGo: ${resources.bytebytego}`,
    `- daily.dev: ${resources.dailyDev}`,
    `- Extra: ${resources.extra}`
  ].join("\n");
}

async function generateEmail(scrapedSources) {
  try {
    return await generateEmailFromOpenRouter(scrapedSources);
  } catch (error) {
    console.warn(
      "OpenRouter generation failed, using fallback email:",
      error instanceof Error ? error.message : error
    );
    return fallbackEmail(scrapedSources);
  }
}

async function collectSourceNotes() {
  if (sourceUrls.length === 0) {
    return [
      {
        url: "manual://fallback",
        title: "Fallback placement plan",
        text: "Prioritize one high-ROI DSA pattern, one core CS revision topic, and one interview communication improvement each day."
      }
    ];
  }

  const results = await Promise.all(
    sourceUrls.map(async (url) => {
      try {
        const response = await fetch(url, {
          headers: {
            "User-Agent": "DailyPlacementBoost/1.0"
          }
        });

        if (!response.ok) {
          throw new Error(`Source fetch failed with status ${response.status}`);
        }

        const html = await response.text();
        const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        const title = titleMatch ? cleanText(titleMatch[1]) : url;
        const text = extractReadableText(html).slice(0, 2500);

        return { url, title, text };
      } catch (error) {
        return {
          url,
          title: url,
          text: `Could not fetch this source. Reason: ${
            error instanceof Error ? error.message : "Unknown error"
          }`
        };
      }
    })
  );

  return results;
}

function extractReadableText(html) {
  return cleanText(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
  );
}

function cleanText(value) {
  return value.replace(/\s+/g, " ").trim();
}

async function generateEmailFromOpenRouter(scrapedSources) {
  if (!env.OPENROUTER_API_KEY) {
    throw new Error("Missing OPENROUTER_API_KEY in .env");
  }

  const prompt = buildPlacementPrompt(scrapedSources);
  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
      "HTTP-Referer": appBaseUrl,
      "X-Title": "Daily Placement Boost"
    },
    body: JSON.stringify({
      model: env.OPENROUTER_MODEL || "openai/gpt-4.1-mini",
      messages: [
        {
          role: "user",
          content: prompt
        }
      ]
    })
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`OpenRouter request failed: ${response.status} ${errorText}`);
  }

  const data = await response.json();
  const text = extractOpenRouterText(data);
  const { subject, body } = splitEmailText(text);
  return { subject, body };
}

function buildPlacementPrompt(scrapedSources) {
  return [
    "You are an expert Technical Placement Mentor and Productivity Coach.",
    "Generate a DAILY EMAIL for a B.Tech Computer Engineering student preparing for tech placements in 2 months.",
    "Goal: Help the student improve in the most impactful way using small daily actions (1 to 2 hours max effort).",
    "Target: Software Engineering / Tech Placements.",
    "Focus areas: DSA, core subjects (OS, DBMS, CN, OOP), projects and resume, system design basics, interview preparation, communication skills.",
    "Strict output format:",
    "Subject: \uD83D\uDE80 Daily Placement Boost - Day {X}",
    "Body:",
    "1\uFE0F\u20E3 Today's Focus (1 line)",
    "- What is today's main theme?",
    "2\uFE0F\u20E3 High-Impact Task (MOST IMPORTANT)",
    "- One task that gives maximum ROI",
    "- Must be doable in 60 to 90 mins",
    "3\uFE0F\u20E3 Quick Revision (15 to 20 mins)",
    "- One concept to revise",
    "4\uFE0F\u20E3 Interview Edge Tip \uD83D\uDCA1",
    "- One smart tip",
    "5\uFE0F\u20E3 Bonus (Optional but Powerful)",
    "- Something extra",
    "Rules: keep the main mentoring content short and practical, be very specific, do not repeat tasks from previous days, focus on consistency over difficulty, energetic but concise tone.",
    "Do not include external resource links yourself; they will be added separately after the main body.",
    `Current day number: ${env.DAY_NUMBER || "1"}.`,
    "Use the source notes below to choose concrete, practical tasks.",
    ...scrapedSources.map(
      (item, index) =>
        `Source ${index + 1}: ${item.title} (${item.url})\nNotes: ${item.text}`
    )
  ].join("\n");
}

function extractOpenRouterText(payload) {
  const choices = Array.isArray(payload.choices) ? payload.choices : [];
  const text = choices[0]?.message?.content;

  if (typeof text !== "string" || !text.trim()) {
    throw new Error("OpenRouter response did not include message content");
  }

  return text.trim();
}

function splitEmailText(text) {
  const subjectMatch = text.match(/Subject:\s*(.+)/i);
  const bodyMatch = text.match(/Body:\s*([\s\S]*)/i);

  return {
    subject:
      subjectMatch
        ? subjectMatch[1].trim()
        : `\uD83D\uDE80 Daily Placement Boost - Day ${env.DAY_NUMBER || "1"}`,
    body: bodyMatch ? bodyMatch[1].trim() : text.trim()
  };
}

function fallbackEmail(scrapedSources) {
  const leadSource = scrapedSources[0];
  const dayNumber = env.DAY_NUMBER || "1";
  const dailyPlans = [
    {
      focus: "Arrays + hashing for OA-style pattern recognition.",
      task:
        "Solve 2 medium problems: Longest Consecutive Sequence and Top K Frequent Elements. Write the time complexity and one-sentence intuition for each.",
      revision:
        "Revise DBMS indexing: clustered vs non-clustered indexes, and why B+ trees are preferred.",
      tip:
        "Practice a 45-second project explanation covering problem, stack, your contribution, and measurable outcome.",
      bonus:
        `Pick one point from ${leadSource.title} and convert it into a resume bullet using action + tech + impact.`
    },
    {
      focus: "Binary search as a speed booster for coding rounds.",
      task:
        "Solve Search in Rotated Sorted Array and Koko Eating Bananas. After solving, note the binary-search condition that changes in each problem.",
      revision:
        "Revise OS deadlock: 4 necessary conditions, prevention, avoidance, and recovery in one page.",
      tip:
        "When explaining code, start with brute force, then optimize. Interviewers score clarity, not just the final answer.",
      bonus:
        "Update one GitHub project README with problem statement, stack, setup, and 2 screenshots."
    },
    {
      focus: "Linked list confidence for pointer-based interview questions.",
      task:
        "Solve Linked List Cycle II and Reorder List. Spend 10 extra minutes tracing pointer movement on paper.",
      revision:
        "Revise CN layers: responsibilities of transport and network layers, plus TCP vs UDP use cases.",
      tip:
        "Keep one failure story ready using STAR: challenge, action, result, and what changed in your approach.",
      bonus:
        "Write 3 crisp resume bullets for your best project and remove any line without a clear outcome."
    }
  ];
  const plan = dailyPlans[(Number(dayNumber) - 1 + dailyPlans.length) % dailyPlans.length];

  return {
    subject: `\uD83D\uDE80 Daily Placement Boost - Day ${dayNumber}`,
    body: [
      "1\uFE0F\u20E3 Today's Focus",
      `- ${plan.focus}`,
      "",
      "2\uFE0F\u20E3 High-Impact Task (MOST IMPORTANT)",
      `- ${plan.task}`,
      "",
      "3\uFE0F\u20E3 Quick Revision (15-20 mins)",
      `- ${plan.revision}`,
      "",
      "4\uFE0F\u20E3 Interview Edge Tip \uD83D\uDCA1",
      `- ${plan.tip}`,
      "",
      "5\uFE0F\u20E3 Bonus (Optional but Powerful)",
      `- ${plan.bonus}`
    ].join("\n")
  };
}

async function sendDailyEmail() {
  if (!env.RESEND_API_KEY) {
    throw new Error("Missing RESEND_API_KEY in .env");
  }
  if (!env.EMAIL_FROM) {
    throw new Error("Missing EMAIL_FROM in .env");
  }

  const targetEmail = resolveTargetEmail();
  const email = await buildDailyEmail();
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.RESEND_API_KEY}`
    },
    body: JSON.stringify({
      from: env.EMAIL_FROM,
      to: [targetEmail],
      subject: email.subject,
      text: email.body
    })
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Resend request failed: ${response.status} ${errorText}`);
  }

  const data = await response.json();
  incrementDayCounter();

  return {
    ok: true,
    subject: email.subject,
    messageId: data.id,
    targetEmail
  };
}

function incrementDayCounter() {
  const filePath = path.join(process.cwd(), ".env");
  if (!fs.existsSync(filePath)) return;

  const currentDay = Number(env.DAY_NUMBER || "1");
  const nextDay = String(Number.isFinite(currentDay) ? currentDay + 1 : 2);
  const source = fs.readFileSync(filePath, "utf8");

  if (/^DAY_NUMBER=/m.test(source)) {
    const updated = source.replace(/^DAY_NUMBER=.*$/m, `DAY_NUMBER=${nextDay}`);
    fs.writeFileSync(filePath, updated, "utf8");
  } else {
    fs.writeFileSync(filePath, `${source.trimEnd()}\nDAY_NUMBER=${nextDay}\n`, "utf8");
  }
}
