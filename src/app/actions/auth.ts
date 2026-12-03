'use server'



import {
  createClient as createCpfAdminClient,
  AuthError as CpfAuthError,
} from '@supabase/supabase-js'
import { headers as cpfHeaders } from 'next/headers'

import { createClient } from '@/lib/supabase/server'
import { redirect } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import { friendlyError } from '@/lib/env'
import { createAdminClient } from '@/lib/supabase/admin'

export type ActionResult = { error?: string; success?: string }

export async function login(formData: FormData): Promise<ActionResult | void> {
  const email = String(formData.get('email') ?? '').trim().toLowerCase()
  const password = String(formData.get('password') ?? '')
  if (!email || !password) return { error: 'Informe e-mail e senha.' }

  try {
    const supabase = await createClient()
    const identidadeCPF = await resolverEmailLoginCPF(email)

    let { data, error } = identidadeCPF
      ? await supabase.auth.signInWithPassword({
          email: identidadeCPF.email,
          password,
        })
      : {
          data: { user: null, session: null },
          error: new CpfAuthError('Invalid login credentials', 400),
        }

    if (
      identidadeCPF?.alunoId &&
      data.user &&
      data.user.id !== identidadeCPF.alunoId
    ) {
      await supabase.auth.signOut({ scope: 'local' })
      data = { user: null, session: null }
      error = new CpfAuthError('Invalid login credentials', 400)
    }
    if (error || !data.user) return { error: 'Credenciais inválidas.' }

    const { data: profile } = await supabase
      .from('users')
      .select('active')
      .eq('id', data.user.id)
      .single()

    if (profile && !profile.active) {
      await supabase.auth.signOut()
      return { error: 'Usuário desativado. Contate o administrador.' }
    }
  } catch (err) {
    console.error('[login]', err)
    return { error: friendlyError(err) ?? 'Não foi possível entrar agora. Tente novamente.' }
  }

  revalidatePath('/', 'layout')
  redirect('/dashboard')
}

export async function logout() {
  try {
    const supabase = await createClient()
    await supabase.auth.signOut()
  } catch (err) {
    console.error('[logout]', err)
  }
  revalidatePath('/', 'layout')
  redirect('/login')
}

// Cadastro público: o usuário escolhe Aluno ou Professor. 'admin' NUNCA é aceito aqui.
export async function register(formData: FormData): Promise<ActionResult> {
  const full_name = String(formData.get('full_name') ?? '').trim()
  const email = String(formData.get('email') ?? '').trim().toLowerCase()
  const password = String(formData.get('password') ?? '')
  const tipo = String(formData.get('tipo') ?? 'aluno')
  const role = tipo === 'professor' ? 'professor' : 'aluno'

  if (!full_name || !email || password.length < 6) {
    return { error: 'Preencha nome, e-mail e senha (mínimo 6 caracteres).' }
  }

  try {
    // Cria já confirmada e SEM enviar e-mail (evita "email rate limit exceeded")
    const admin = createAdminClient()
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name, role },
    })

    if (error) {
      if (/already|registered|exists/i.test(error.message)) {
        return { error: 'Já existe uma conta com este e-mail.' }
      }
      return { error: friendlyError(error) ?? error.message }
    }

    // Garante o perfil com o tipo escolhido (aluno ou professor, nunca admin)
    const { error: profileError } = await admin
      .from('users')
      .upsert({ id: data.user.id, full_name, email, role, active: true }, { onConflict: 'id' })

    if (profileError) {
      await admin.auth.admin.deleteUser(data.user.id)
      return { error: `Erro ao salvar perfil: ${profileError.message}` }
    }
  } catch (err) {
    console.error('[register]', err)
    return { error: friendlyError(err) ?? 'Não foi possível criar a conta agora.' }
  }

  return { success: 'Conta criada! Faça login.' }
}

// ======================================================
// SENAI MT - AUTENTICACAO ALTERNATIVA POR CPF
// ======================================================

type IdentidadeLoginCPF = {
  email: string
  alunoId?: string
}

const tentativasCPF = new Map<
  string,
  { quantidade: number; expira: number }
>()

function permitirTentativaCPF(
  chave: string,
  limite: number
): boolean {
  const agora = Date.now()

  for (const [id, item] of tentativasCPF) {
    if (item.expira <= agora) {
      tentativasCPF.delete(id)
    }
  }

  const atual = tentativasCPF.get(chave)

  if (!atual) {
    if (tentativasCPF.size >= 10000) {
      return false
    }

    tentativasCPF.set(chave, {
      quantidade: 1,
      expira: agora + 5 * 60 * 1000,
    })

    return true
  }

  if (atual.quantidade >= limite) {
    return false
  }

  atual.quantidade += 1

  return true
}

async function resolverEmailLoginCPF(
  identificador: string
): Promise<IdentidadeLoginCPF | null> {
  try {
    if (typeof identificador !== 'string') {
      return null
    }

    const valor = identificador.trim()

    if (!valor || valor.length > 254) {
      return null
    }

    // Preserva o login tradicional por e-mail.
    if (valor.includes('@')) {
      return { email: valor }
    }

    // Aceita CPF com ou sem pontuacao.
    if (!/^[\d.\-\s]+$/.test(valor)) {
      return null
    }

    const cpf = valor.replace(/\D/g, '')

    if (!/^\d{11}$/.test(cpf)) {
      return null
    }

    // Protecao adicional por instancia do servidor.
    const h = await cpfHeaders()

    const ip =
      h.get('x-vercel-forwarded-for')
        ?.split(',')[0]?.trim() || 'local'

    if (!permitirTentativaCPF('ip:' + ip, 100)) {
      return null
    }

    if (!permitirTentativaCPF('cpf:' + cpf, 10)) {
      return null
    }

    const cpfFormatado = cpf.replace(
      /(\d{3})(\d{3})(\d{3})(\d{2})/,
      '$1.$2.$3-$4'
    )

    const url = process.env.NEXT_PUBLIC_SUPABASE_URL
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY

    if (!url || !key) {
      return null
    }

    // Cliente administrativo exclusivo do servidor.
    const admin = createCpfAdminClient(url, key, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
      },
    })

    // Localiza o aluno pelo CPF cadastrado.
    const { data: documento, error: erroDocumento } =
      await admin
        .from('alunos_documentos')
        .select('aluno_id')
        .in('cpf', [cpf, cpfFormatado])
        .maybeSingle()

    if (
      erroDocumento ||
      !documento ||
      typeof documento.aluno_id !== 'string'
    ) {
      return null
    }

    // Localiza a conta real no Supabase Auth.
    const { data: conta, error: erroConta } =
      await admin.auth.admin.getUserById(
        documento.aluno_id
      )

    if (
      erroConta ||
      !conta.user?.email ||
      conta.user.id !== documento.aluno_id
    ) {
      return null
    }

    return {
      email: conta.user.email,
      alunoId: documento.aluno_id,
    }

  } catch {
    // Nao revela se um CPF existe no sistema.
    return null
  }
}
