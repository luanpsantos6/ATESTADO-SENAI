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
import { normalizarCPF, validarCPF } from '@/lib/cpf'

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

    if (!profile || profile.active !== true) {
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

// Cadastro publico sujeito a verificacao administrativa.
export async function register(
  formData: FormData
): Promise<ActionResult> {

  const full_name = String(
    formData.get('full_name') ?? ''
  ).trim()

  const email = String(
    formData.get('email') ?? ''
  ).trim().toLowerCase()

  const cpfOriginal = String(
    formData.get('cpf') ?? ''
  ).trim()

  const cpf = normalizarCPF(cpfOriginal)

  const password = String(
    formData.get('password') ?? ''
  )

  const tipo = String(
    formData.get('tipo') ?? 'aluno'
  )

  const mensagemGenerica =
    'Não foi possível concluir o cadastro. ' +
    'Verifique os dados ou procure a administração.'

  if (
    full_name.length < 3 ||
    full_name.length > 200
  ) {
    return {
      error: 'Informe seu nome completo.',
    }
  }

  if (
    cpfOriginal.length > 20 ||
    !/^[\d.\-\s]+$/.test(cpfOriginal) ||
    !validarCPF(cpf)
  ) {
    return {
      error: 'Informe um CPF válido.',
    }
  }

  if (
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    return {
      error: 'Informe um e-mail válido.',
    }
  }

  if (
    password.length < 8 ||
    password.length > 128
  ) {
    return {
      error: 'A senha deve possuir entre 8 e 128 caracteres.',
    }
  }

  if (
    tipo !== 'aluno' &&
    tipo !== 'professor'
  ) {
    return {
      error: 'Tipo de usuário inválido.',
    }
  }

  try {
    // Protecao adicional por instancia.
    const h = await cpfHeaders()

    const ip =
      h.get('x-vercel-forwarded-for')
        ?.split(',')[0]?.trim() || 'local'

    if (!permitirTentativaCPF(
      'registro-ip:' + ip,
      15
    )) {
      return {
        error: 'Muitas tentativas. Tente novamente mais tarde.',
      }
    }

    const admin = createAdminClient()

    const cpfFormatado = cpf.replace(
      /(\d{3})(\d{3})(\d{3})(\d{2})/,
      '$1.$2.$3-$4'
    )

    // Verifica se o CPF ja possui vinculo.
    const {
      data: documentoExistente,
      error: erroConsulta,
    } = await admin
      .from('alunos_documentos')
      .select('aluno_id')
      .in('cpf', [cpf, cpfFormatado])
      .limit(1)

    if (
      erroConsulta ||
      documentoExistente?.length
    ) {
      return {
        error: mensagemGenerica,
      }
    }

    // Nenhum cadastro publico recebe permissoes
    // administrativas ou de professor automaticamente.
    const role = 'aluno'

    const {
      data,
      error,
    } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: false,
      user_metadata: {
        full_name,
        role,
        requested_role: tipo,
      },
    })

    if (error || !data.user) {
      return {
        error: mensagemGenerica,
      }
    }

    const usuarioId = data.user.id

    try {
      // Cria o perfil desativado.
      const {
        error: profileError,
      } = await admin
        .from('users')
        .upsert(
          {
            id: usuarioId,
            full_name,
            email,
            role,
            active: false,
          },
          {
            onConflict: 'id',
          }
        )

      if (profileError) {
        throw profileError
      }

      // Vincula o CPF ao usuario criado.
      const {
        error: cpfError,
      } = await admin
        .from('alunos_documentos')
        .insert({
          aluno_id: usuarioId,
          cpf,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })

      if (cpfError) {
        throw cpfError
      }

    } catch {
      // Remove a conta recem-criada caso o
      // cadastro do perfil ou CPF falhe.
      const {
        error: rollbackError,
      } = await admin.auth.admin.deleteUser(
        usuarioId
      )

      if (rollbackError) {
        console.error(
          '[register] Falha na reversao do cadastro',
          usuarioId
        )
      }

      return {
        error: mensagemGenerica,
      }
    }

    return {
      success:
        'Cadastro realizado! Aguarde a verificação ' +
        'e a liberação do acesso pela administração.',
    }

  } catch {
    console.error('[register] Falha no cadastro')

    return {
      error: mensagemGenerica,
    }
  }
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
