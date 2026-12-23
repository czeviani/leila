import { Request, Response, NextFunction } from 'express'
import { supabaseAdmin, createUserSupabase } from '../config/supabase'

const APP = 'leila'
const TTL_MS = 60_000
const MAX_ENTRADAS = 500
const acessos = new Map<string, { liberado: boolean; ate: number }>()

/** `null` = não deu para verificar (tratado como negado). Só guarda em cache resposta definitiva. */
export async function temAcessoAoLeila(
  supabase: import('@supabase/supabase-js').SupabaseClient,
  email: string | undefined,
): Promise<boolean | null> {
  if (!email) return false
  const chave = email.toLowerCase()
  const e = acessos.get(chave)
  if (e && e.ate > Date.now()) return e.liberado
  acessos.delete(chave)
  try {
    const { data, error } = await supabase.from('authorized_users').select('apps').eq('email', email).limit(1).maybeSingle()
    if (error) return null
    const apps = (data as { apps?: unknown } | null)?.apps
    const liberado = Array.isArray(apps) && apps.includes(APP)
    if (acessos.size >= MAX_ENTRADAS) acessos.delete(acessos.keys().next().value as string)
    acessos.set(chave, { liberado, ate: Date.now() + TTL_MS })
    return liberado
  } catch {
    return null
  }
}

export function limparCacheDeAcesso() { acessos.clear() }

export const authMiddleware = async (req: Request, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization
  if (!authHeader?.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing authorization token' })
  }

  const token = authHeader.replace('Bearer ', '')
  const { data: { user }, error } = await supabaseAdmin.auth.getUser(token)

  if (error || !user) {
    return res.status(401).json({ error: 'Invalid or expired token' })
  }

  const supabase = createUserSupabase(token)
  // O projeto Supabase é compartilhado: token válido não basta, é preciso ter 'leila' em `authorized_users`.
  // Lê com o JWT do usuário (a RLS só mostra a linha dele). Erro de consulta nega (falha fechado).
  const liberado = await temAcessoAoLeila(supabase, user.email)
  if (liberado === null) return res.status(503).json({ error: 'Não foi possível verificar o acesso. Tente de novo.' })
  if (!liberado) return res.status(403).json({ error: 'Acesso não autorizado.' })

  req.user = user
  req.supabase = supabase
  next()
}

// Extend Express types
declare global {
  namespace Express {
    interface Request {
      user?: import('@supabase/supabase-js').User
      supabase?: import('@supabase/supabase-js').SupabaseClient
    }
  }
}
