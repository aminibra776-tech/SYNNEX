import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);

  try {
    const authorization = req.headers.get("Authorization");
    const token = authorization?.toLowerCase().startsWith("bearer ")
      ? authorization.slice(7).trim()
      : "";
    if (!token) return json({ error: "Sign in to use SYNNEX AI." }, 401);

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const publishableKeysRaw = Deno.env.get("SUPABASE_PUBLISHABLE_KEYS");
    const geminiApiKey = Deno.env.get("GEMINI_API_KEY");
    if (!supabaseUrl || !publishableKeysRaw) {
      console.error("Supabase function environment is incomplete.");
      return json({ error: "SYNNEX AI is temporarily unavailable. Please try again later." }, 503);
    }
    if (!geminiApiKey) {
      return json({ error: "SYNNEX AI is not configured yet. The administrator must add the Gemini API key." }, 503);
    }

    const publishableKeys = JSON.parse(publishableKeysRaw);
    const publishableKey = publishableKeys.default;
    if (!publishableKey) throw new Error("Supabase publishable key is unavailable.");

    const supabase = createClient(supabaseUrl, publishableKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: userData, error: authError } = await supabase.auth.getUser(token);
    if (authError || !userData.user) return json({ error: "Your session is invalid or expired. Sign in again." }, 401);

    const body = await req.json();
    const classId = typeof body.classId === "string" ? body.classId : "";
    const messages = Array.isArray(body.messages) ? body.messages : [];
    if (!classId) return json({ error: "Select an approved class before chatting." }, 400);
    if (messages.length < 1 || messages.length > 12) return json({ error: "Send between 1 and 12 recent messages." }, 400);

    const { data: membership, error: membershipError } = await supabase
      .from("class_memberships")
      .select("id")
      .eq("user_id", userData.user.id)
      .eq("class_id", classId)
      .eq("status", "approved")
      .maybeSingle();

    if (membershipError) {
      console.error("Membership verification failed:", membershipError.message);
      return json({ error: "Unable to verify your class access." }, 500);
    }
    if (!membership) return json({ error: "You do not have approved access to this class." }, 403);

    const contents = [];
    for (const message of messages) {
      if (!message || !["user", "assistant"].includes(message.role) || typeof message.content !== "string") {
        return json({ error: "The conversation contains an invalid message." }, 400);
      }
      const content = message.content.trim();
      if (!content || content.length > 4000) return json({ error: "Each message must be between 1 and 4,000 characters." }, 400);
      contents.push({
        role: message.role === "assistant" ? "model" : "user",
        parts: [{ text: content }],
      });
    }
    if (contents[contents.length - 1]?.role !== "user") {
      return json({ error: "Your latest message must be from you." }, 400);
    }

    const controller = new AbortController();
    console.log("Starting Gemini request with gemini-3.5-flash-lite.");
    const timeout = setTimeout(() => controller.abort(), 25000);
    let providerResponse: Response;
    try {
      providerResponse = await fetch(
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": geminiApiKey },
          body: JSON.stringify({
            systemInstruction: {
              parts: [{
                text: "You are SYNNEX AI, the academic assistant inside the SYNNEX university class platform. Be accurate, clear, calm, and supportive. Help students understand concepts, solve problems step by step, plan revision, create practice questions, and improve academic writing. Adapt explanations to the student's level. Never fabricate facts, citations, class announcements, deadlines, uploaded notes, or access to platform records. You do not currently have access to the class database or its files unless their contents are included in the conversation. If asked about private class information, explain that limitation. For calculations, show enough working to be checked. Encourage learning rather than simply doing assessed work dishonestly."
              }],
            },
            contents,
            generationConfig: {
              temperature: 0.45,
              maxOutputTokens: 1200,
              thinkingConfig: { thinkingLevel: "low" },
            },
          }),
          signal: controller.signal,
        },
      );
    } catch (error) {
      if (controller.signal.aborted) throw new Error("Signal timed out");
      throw error;
    } finally {
      clearTimeout(timeout);
    }

    console.log("Gemini response received:", providerResponse.status);
    if (!providerResponse.ok) {
      const providerError = await providerResponse.text();
      console.error("Gemini API request failed:", providerResponse.status, providerError.slice(0, 500));
      if (providerResponse.status === 429) return json({ error: "SYNNEX AI is busy or its current API quota has been reached. Try again shortly." }, 429);
      if (providerResponse.status === 401 || providerResponse.status === 403) return json({ error: "The Gemini API key was rejected. Check the key in Supabase Function Secrets." }, 502);
      if (providerResponse.status === 503) return json({ error: "Gemini is temporarily experiencing high demand. Please try again in a moment." }, 503);
      return json({ error: "The AI service could not complete that request. Please try again." }, 502);
    }

    const result = await providerResponse.json();
    const reply = result?.candidates?.[0]?.content?.parts?.map((part: { text?: string }) => part.text || "").join("").trim();
    if (!reply) return json({ error: "The AI service returned an empty response. Please try again." }, 502);
    return json({ reply, model: "gemini-3.5-flash-lite" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("SYNNEX AI function error:", message);
    if (error instanceof Error && (error.name === "AbortError" || /timed out|signal timed out/i.test(error.message))) {
      return json({ error: "SYNNEX AI is taking longer than expected. Please try again." }, 504);
    }
    return json({ error: "Something went wrong while contacting SYNNEX AI." }, 500);
  }
});