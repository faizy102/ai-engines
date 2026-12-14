'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { loginBody, type SessionResponse } from '@xy/shared';
import { Button } from '@xy/ui/components/button';
import { FormField } from '@xy/ui/components/form-field';
import { Input } from '@xy/ui/components/input';
import type { z } from 'zod';
import { AuthCard } from '@/components/common/auth-card';
import { apiRequest, errorMessage } from '@/lib/api-client';
import { safeNext } from '@/lib/safe-redirect';
import { useSession } from '@/lib/session-store';

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNext(params.get('next'));
  const status = useSession((s) => s.status);
  const setSession = useSession((s) => s.setSession);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (status === 'authenticated') router.replace(next);
  }, [status, next, router]);

  const form = useForm<z.input<typeof loginBody>, unknown, z.output<typeof loginBody>>({
    resolver: zodResolver(loginBody),
    defaultValues: { email: '', password: '' },
  });

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null);
    try {
      const session = await apiRequest<SessionResponse>('/v1/auth/login', {
        method: 'POST',
        body: values,
        auth: false,
        org: false,
      });
      setSession(session);
      router.replace(next);
    } catch (err) {
      setFormError(errorMessage(err));
    }
  });

  return (
    <AuthCard
      title="Sign in"
      description="Welcome back to XY AI."
      footer={
        <>
          New here?{' '}
          <Link href="/register" className="font-medium text-foreground underline-offset-4 hover:underline">
            Create an account
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="grid gap-4" noValidate>
        <FormField id="email" label="Email" error={form.formState.errors.email?.message}>
          {(p) => <Input {...p} type="email" autoComplete="email" autoFocus {...form.register('email')} />}
        </FormField>
        <FormField id="password" label="Password" error={form.formState.errors.password?.message}>
          {(p) => <Input {...p} type="password" autoComplete="current-password" {...form.register('password')} />}
        </FormField>
        {formError && (
          <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {formError}
          </p>
        )}
        <Button type="submit" disabled={form.formState.isSubmitting} className="w-full">
          {form.formState.isSubmitting && <Loader2 className="animate-spin" />}
          Sign in
        </Button>
      </form>
    </AuthCard>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
