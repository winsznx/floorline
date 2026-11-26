import { Suspense } from 'react'
import { SiteHeader } from '@/components/site'
import { SignIn } from './sign-in'

export const metadata = { title: 'Sign in' }

export default function SignInPage() {
  return (
    <>
      <SiteHeader />
      <main className="mx-auto max-w-xl px-4 py-14 sm:px-6">
        <Suspense>
          <SignIn />
        </Suspense>
      </main>
    </>
  )
}
