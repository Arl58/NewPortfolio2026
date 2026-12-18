import contactFormConfig from "../../src/lib/contact-form.config.json" with { type: "json" };

const RATE_LIMIT = 5;
const RATE_WINDOW_MS = 60_000;
const rateBuckets = new Map();

function resolveInboxHost() {
  const apiBase = process.env.GODADDY_API_BASE_URL || "";
  if (apiBase.includes("dev-godaddy.com")) return "reamaze.dev-godaddy.com";
  if (apiBase.includes("test-godaddy.com")) return "reamaze.test-godaddy.com";
  return "reamaze.godaddy.com";
}

function getVisitorIp(event) {
  const headers = event.headers || {};
  const cfIp = headers["cf-connecting-ip"] || headers["CF-Connecting-IP"];
  if (cfIp?.trim()) return cfIp.trim();

  const xff = headers["x-forwarded-for"] || headers["X-Forwarded-For"];
  if (xff?.trim()) return xff.split(",")[0].trim();

  return event.requestContext?.http?.sourceIp || "unknown";
}

function isRateLimited(ip) {
  const now = Date.now();
  const bucket = rateBuckets.get(ip);

  if (!bucket || now > bucket.resetAt) {
    rateBuckets.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return false;
  }

  if (bucket.count >= RATE_LIMIT) return true;

  bucket.count++;
  return false;
}

function json(statusCode, body) {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
    body: JSON.stringify(body),
  };
}

export const handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return json(405, { success: false, error: "Method not allowed" });
  }

  let body;
  try {
    body = JSON.parse(event.body || "{}");
  } catch {
    return json(400, { success: false, error: "Invalid JSON body" });
  }

  const params = event.queryStringParameters || {};
  const formName = params.formName;

  if (body?._gotcha) {
    return json(200, { success: true });
  }

  const email = body?.user?.email;
  const mobile = body?.user?.mobile;
  if (!email && !mobile) {
    return json(400, { success: false, error: "user.email or user.mobile is required" });
  }

  const messageBody = body?.conversation?.messages_attributes?.[0]?.body;
  if (!messageBody) {
    return json(400, { success: false, error: "conversation message body is required" });
  }

  const formConfig = contactFormConfig.forms?.[formName];
  if (!formConfig) {
    return json(404, { success: false, error: `Form "${formName}" not configured` });
  }

  const visitorIp = getVisitorIp(event);
  if (isRateLimited(visitorIp)) {
    return json(429, { success: false, error: "Too many requests" });
  }

  const payload = {
    conversation: {
      message: { body: messageBody },
      category_id: formConfig.categoryId,
      user: body.user,
      data: {
        __gd_contact_form_title: formName,
        ...body.conversation?.data,
        __gd_type: "contact",
        ...(formConfig.overrideEmail && { __gd_override_email: formConfig.overrideEmail }),
      },
    },
  };

  const inboxHost = resolveInboxHost();
  const url = `https://${formConfig.brandId}.${inboxHost}/api/v2/contact`;

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Airo-Contact-Form": "true",
        "X-Forwarded-For": visitorIp,
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      return json(502, { success: false, error: "Failed to submit contact form" });
    }

    return json(200, { success: true });
  } catch {
    return json(502, { success: false, error: "Failed to submit contact form" });
  }
};
