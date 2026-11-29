import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

type OutboxRow = {
  id: string;
  recipient_user_id: string;
  title: string;
  message: string;
  context: Record<string, unknown>;
  status: string;
  attempts: number;
};

const escapeHtml = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char] ?? char));

function equalSecret(expected: string, received: string): boolean {
  const a = new TextEncoder().encode(expected);
  const b = new TextEncoder().encode(received);
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a[i] ^ b[i];
  return mismatch === 0;
}

async function signOutboxId(id: string, issuedAt: number, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}:${issuedAt}`));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function renderEmail(row: OutboxRow, recipientName: string, siteUrl: string): string {
  const labels: Record<string, string> = {
    food_name: 'Alimento', organization_name: 'Organización', request_type: 'Tipo de solicitud',
    scheduled_at: 'Fecha coordinada', response_message: 'Mensaje',
  };
  const details = Object.entries(row.context ?? {})
    .filter(([key, value]) => value != null && value !== '' && key in labels)
    .map(([key, rawValue]) => {
      let value = rawValue;
      if (key === 'request_type') value = rawValue === 'membership' ? 'Solicitud para unirse' : 'Solicitud de ración';
      if (key === 'scheduled_at') {
        const date = new Date(String(rawValue));
        if (!Number.isNaN(date.getTime())) value = new Intl.DateTimeFormat('es-DO', { dateStyle: 'long', timeStyle: 'short', timeZone: 'America/Santo_Domingo' }).format(date);
      }
      return `<tr><td style="padding:8px 0;color:#668071;font-size:14px;width:150px">${labels[key]}</td><td style="padding:8px 0;color:#173e2c;font-size:14px;font-weight:600">${escapeHtml(value)}</td></tr>`;
    }).join('');
  const href = `${siteUrl.replace(/\/$/, '')}/login`;
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#f4f7f2;font-family:Arial,Helvetica,sans-serif;color:#173e2c"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f7f2;padding:32px 12px"><tr><td align="center"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:620px;background:#fff;border:1px solid #e2eadd;border-radius:20px;overflow:hidden"><tr><td style="padding:25px 32px;background:#e9f3e4"><div style="font-size:22px;font-weight:700;color:#17432e">🌿 FoodShare</div><div style="margin-top:18px;color:#2b7a4b;font-size:12px;font-weight:700;letter-spacing:1.5px">UNA ACTUALIZACIÓN PARA TI</div></td></tr><tr><td style="padding:32px"><p style="margin:0 0 8px;color:#53715e;font-size:15px">Hola ${escapeHtml(recipientName)},</p><h1 style="margin:0 0 14px;color:#173e2c;font-size:26px;line-height:1.25">${escapeHtml(row.title)}</h1><p style="margin:0;color:#617768;font-size:16px;line-height:1.65">${escapeHtml(row.message)}</p>${details ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:22px;padding:12px 16px;background:#f7faf5;border:1px solid #e6eee2;border-radius:12px">${details}</table>` : ''}<table role="presentation" cellspacing="0" cellpadding="0" style="margin-top:26px"><tr><td style="border-radius:10px;background:#23794b"><a href="${escapeHtml(href)}" style="display:inline-block;padding:14px 22px;color:#fff;text-decoration:none;font-size:15px;font-weight:700">Abrir FoodShare</a></td></tr></table><p style="margin:28px 0 0;color:#87958b;font-size:13px;line-height:1.6">Este correo es un aviso automático de FoodShare. Para responder o coordinar, inicia sesión y continúa desde la aplicación.</p></td></tr><tr><td style="padding:18px 32px;background:#f9fbf8;border-top:1px solid #edf1ea;color:#8a978e;font-size:12px">FoodShare · Alimentos que conectan comunidades</td></tr></table></td></tr></table></body></html>`;
}

Deno.serve(async (request) => {
  if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const resendKey = Deno.env.get('RESEND_API_KEY');
  const from = Deno.env.get('FOODSHARE_FROM_EMAIL');
  const siteUrl = Deno.env.get('FOODSHARE_SITE_URL');
  if (!supabaseUrl || !serviceKey || !resendKey || !from || !siteUrl) return Response.json({ error: 'Missing server email configuration' }, { status: 500 });

  let outboxId: string;
  let issuedAt: number;
  try { ({ outbox_id: outboxId, issued_at: issuedAt } = await request.json()); }
  catch { return Response.json({ error: 'Invalid request body' }, { status: 400 }); }
  if (!outboxId || !/^[0-9a-f-]{36}$/i.test(outboxId)) return Response.json({ error: 'Invalid outbox id' }, { status: 400 });
  const hookSecret = Deno.env.get('EMAIL_WEBHOOK_SECRET') ?? '';
  const now = Math.floor(Date.now() / 1000);
  if (!hookSecret || !Number.isInteger(issuedAt) || issuedAt > now + 60 || now - issuedAt > 600
    || !equalSecret(await signOutboxId(outboxId, issuedAt, hookSecret), request.headers.get('x-foodshare-hook-signature') ?? '')) {
    return new Response('Unauthorized', { status: 401 });
  }

  const supabase = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: row, error: readError } = await supabase.from('email_notification_outbox').select('*').eq('id', outboxId).maybeSingle();
  if (readError || !row) return Response.json({ error: 'Notification not found' }, { status: 404 });
  const item = row as OutboxRow;
  if (item.status === 'sent' || item.status === 'sending') return Response.json({ ok: true, status: item.status });
  const { data: claimed, error: claimError } = await supabase.from('email_notification_outbox')
    .update({ status: 'sending', attempts: item.attempts + 1, error_message: null })
    .eq('id', item.id).eq('status', item.status).select('id').maybeSingle();
  if (claimError || !claimed) return Response.json({ ok: true, status: 'already_claimed' });

  try {
    const { data: profile, error: profileError } = await supabase.from('profiles').select('email, full_name').eq('id', item.recipient_user_id).maybeSingle();
    if (profileError || !profile?.email) throw new Error('No hay un correo de destino asociado a la cuenta.');
    let response: Response | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': `foodshare-${item.id}` },
        body: JSON.stringify({ from, to: [profile.email], subject: item.title, html: renderEmail(item, profile.full_name, siteUrl) }),
      });
      if (response.ok || response.status < 500) break;
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    }
    if (!response?.ok) throw new Error(`Proveedor de correo respondió ${response?.status ?? 'sin respuesta'}: ${(await response?.text() ?? '').slice(0, 500)}`);
    const { error: updateError } = await supabase.from('email_notification_outbox').update({ status: 'sent', sent_at: new Date().toISOString(), error_message: null }).eq('id', item.id);
    if (updateError) throw updateError;
    return Response.json({ ok: true, status: 'sent' });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'No se pudo enviar el correo.';
    await supabase.from('email_notification_outbox').update({ status: 'failed', error_message: message }).eq('id', item.id);
    return Response.json({ error: message }, { status: 500 });
  }
});
