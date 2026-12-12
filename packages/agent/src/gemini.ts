// The one place the agent talks to the model: Gemini's generateContent, JSON out.
// Older models (2.5) are closed to new API keys, and 3.5-flash regularly takes >20 s and times out,
// so the default is gemini-flash-lite-latest (~0.5-1 s) with gemini-3.1-flash-lite as backup.
export const geminiModel = () => process.env.GEMINI_MODEL || 'gemini-flash-lite-latest'
const BACKUP_MODEL = 'gemini-3.1-flash-lite'
const PRIMARY_ATTEMPT_TIMEOUT_MS = 10_000

export async function geminiJson(req: { system: string; user: string; apiKey: string; signal?: AbortSignal }): Promise<string> {
  const models = [...new Set([geminiModel(), BACKUP_MODEL])]
  let lastError: Error | null = null
  for (const [i, model] of models.entries()) {
    const hasBackup = i < models.length - 1
    const signal = hasBackup
      ? req.signal
        ? AbortSignal.any([req.signal, AbortSignal.timeout(PRIMARY_ATTEMPT_TIMEOUT_MS)])
        : AbortSignal.timeout(PRIMARY_ATTEMPT_TIMEOUT_MS)
      : req.signal

    let res: Response
    try {
      res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': req.apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: req.system }] },
          contents: [{ role: 'user', parts: [{ text: req.user }] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.2 },
        }),
        signal,
      })
    } catch (err) {
      if (hasBackup && !req.signal?.aborted) {
        lastError = err instanceof Error ? err : new Error(String(err))
        continue // primary timed out or network-errored: try the backup model
      }
      throw err
    }

    if (!res.ok) {
      lastError = new Error(`Gemini API error (${model}, ${res.status}): ${await res.text().catch(() => '')}`)
      if (res.status === 429 || res.status >= 500) continue // busy: try the backup model
      throw lastError
    }
    const body = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] }
    const text = body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('')
    if (!text) throw new Error(`Gemini (${model}) returned no text`)
    return text
  }
  throw lastError ?? new Error('Gemini: no model answered')
}
