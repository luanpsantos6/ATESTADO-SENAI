'use client'

import { useState } from 'react'
import { formatarCPF } from '@/lib/cpf'
import Link from 'next/link'
import { register } from '@/app/actions/auth'
import AuthShell from '@/components/AuthShell'
import SubmitButton from '@/components/SubmitButton'

const inputClass =
  'w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-600 outline-none'

export default function RegisterPage() {
  const [cpf, setCpf] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)

  async function handleSubmit(formData: FormData) {
    setError(null)
    setSuccess(null)
    const result = await register(formData)
    if (result.error) setError(result.error)
    else if (result.success) setSuccess(result.success)
  }

  return (
    <AuthShell title="Criar Conta" subtitle="SENAI MT — Sistema de Atestados">
      <form action={handleSubmit} className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Nome completo</label>
          <input name="full_name" type="text" required className={inputClass} />
        </div>
        <div>
          <label
            htmlFor="cpf"
            className="block text-sm font-medium text-gray-700 mb-1"
          >
            CPF
          </label>
          <input
            id="cpf"
            name="cpf"
            type="text"
            inputMode="numeric"
            placeholder="000.000.000-00"
            maxLength={14}
            value={cpf}
            onChange={(e) => setCpf(formatarCPF(e.target.value))}
            autoComplete="off"
            required
            className={inputClass}
          />
          <p className="text-xs text-gray-500 mt-1">
            Você poderá utilizar seu CPF para acessar o sistema.
          </p>
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">E-mail</label>
          <input name="email" type="email" required className={inputClass} />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Tipo de usuário solicitado</label>
          <select name="tipo" required defaultValue="aluno" className={inputClass}>
            <option value="aluno">Aluno</option>
            <option value="professor">Professor</option>
          </select>
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Senha</label>
          <input name="password" type="password" required minLength={8} className={inputClass} />
        </div>

        {error && <div className="bg-red-50 text-red-600 text-sm p-3 rounded-lg">{error}</div>}
        {success && (
          <div className="bg-green-50 text-green-600 text-sm p-3 rounded-lg">{success}</div>
        )}

        <p className="text-xs text-gray-500">
          Seu cadastro será analisado pela administração
          antes da liberação do acesso.
        </p>

        <SubmitButton
          pendingText="Criando..."
          className="w-full bg-blue-700 text-white py-2.5 rounded-lg font-medium hover:bg-blue-800"
        >
          Criar conta
        </SubmitButton>
      </form>

      <p className="mt-6 text-center text-sm text-gray-500">
        Já tem conta?{' '}
        <Link href="/login" className="text-blue-700 hover:underline font-medium">
          Entrar
        </Link>
      </p>
    </AuthShell>
  )
}
