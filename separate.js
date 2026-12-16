const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
});
const fail = (error, status) => json({ ok: false, error }, status);

export async function onRequestPost({ request, env }) {
  const falKey = env.FAL_KEY;
  if (typeof falKey !== "string" || !falKey.trim()) {
    return fail("Service IA non configuré : secret FAL_KEY absent dans Cloudflare Pages.", 503);
  }

  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  if (!contentType.startsWith("multipart/form-data")) {
    return fail("Envoi multipart/form-data requis.", 415);
  }

  let form;
  try {
    form = await request.formData();
  } catch {
    return fail("Formulaire audio illisible.", 400);
  }

  const file = form.get("file");
  if (!(file instanceof File) || !file.size) {
    return fail("Fichier audio manquant.", 400);
  }
  if (file.size > 8 * 1024 * 1024) {
    return fail("Fichier trop volumineux : limite provisoire de 8 Mo.", 413);
  }
  if (file.type && !file.type.toLowerCase().startsWith("audio/") &&
      !["application/ogg", "application/octet-stream"].includes(file.type.toLowerCase())) {
    return fail("Format audio non pris en charge.", 415);
  }

  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + 0x8000, bytes.length)));
    }
    const audioUrl = `data:${file.type || "audio/mpeg"};base64,${btoa(binary)}`;

    const upstream = await fetch("https://fal.run/fal-ai/demucs", {
      method: "POST",
      headers: {
        "Authorization": `Key ${falKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        audio_url: audioUrl,
        model: "htdemucs_6s",
        stems: ["vocals", "drums", "bass", "other", "guitar", "piano"],
        output_format: "mp3"
      })
    });

    const raw = await upstream.text();
    let result;
    try { result = JSON.parse(raw); } catch { result = null; }

    if (!upstream.ok) {
      const message = result?.detail || result?.error || `fal.ai HTTP ${upstream.status}`;
      return fail(typeof message === "string" ? message.slice(0, 300) : `fal.ai HTTP ${upstream.status}`, 502);
    }

    const stems = {};
    for (const name of ["vocals", "drums", "bass", "other", "guitar", "piano"]) {
      const item = result?.[name];
      if (item && typeof item.url === "string" && item.url.startsWith("https://")) {
        stems[name] = {
          url: item.url,
          content_type: item.content_type || "audio/mpeg",
          file_name: item.file_name || `${name}.mp3`
        };
      }
    }
    if (!stems.vocals) {
      return fail("fal.ai n'a pas retourné la piste vocale attendue.", 502);
    }
    return json({ ok: true, provider: "fal.ai", model: "fal-ai/demucs", stems });
  } catch {
    return fail("Échec de la séparation audio auprès de fal.ai.", 502);
  }
}
