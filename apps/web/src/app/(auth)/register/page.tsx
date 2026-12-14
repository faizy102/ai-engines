'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { registerBody, type SessionResponse } from '@xy/shared';
import { Button } from '@xy/ui/components/button';
import { FormField } from '@xy/ui/components/form-field';
import { Input } from '@xy/ui/components/input';
import { z } from 'zod';
import { AuthCard } from '@/components/common/auth-card';
import { apiRequest, ApiError, errorMessage } from '@/lib/api-client';
import { useSession } from '@/lib/session-store';

function RegisterForm() {
  const router = useRouter();
  const params = useSearchParams();
  const invitationToken = params.get('invite') ?? undefined;
  const invitedEmail = params.get('email') ?? '';
  const status = useSession((s) => s.status);
  const setSession = useSession((s) => s.setSession);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (status === 'authenticated') router.replace('/');
  }, [status, router]);

  // Organization name is required unless joining through an invitation.
  const schema = registerBody.superRefine((v, ctx) => {
    if (!v.invitationToken && !v.organizationName) {
      ctx.addIssue({ code: 'custom', path: ['organizationName'], message: 'Name your organization' });
    }
  });

  const form = useForm<z.input<typeof schema>, unknown, z.output<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { name: '', email: invitedEmail, password: '', organizationName: '', invitationToken },
  });

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null);
    try {
      const body = { ...values, organizationName: values.organizationName || undefined };
      const session = await apiRequest<SessionResponse>('/v1/auth/register', {
        method: 'POST',
        body,
        auth: false,
        org: false,
      });
      setSession(session);
      router.replace(invitationToken ? '/' : '/?welcome=1');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'SIGNUP_DISABLED') {
        setFormError('Self-service sign-up is disabled on this server. Ask an administrator for an invitation.');
      } else {
        setFormError(errorMessage(err));
      }
    }
  });

  const errors = form.formState.errors;

  return (
    <AuthCard
      title={invitationToken ? 'Create your account' : 'Create your workspace'}
      description={
        invitationToken
          ? 'Create an account to accept your invitation.'
          : 'Start with a private, self-hosted AI workspace for your organization.'
      }
      footer={
        <>
          Already have an account?{' '}
          <Link
            href={invitationToken ? `/login?next=${encodeURIComponent(`/invite/${invitationToken}`)}` : '/login'}
            className="font-medium text-foreground underline-offset-4 hover:underline"
          >
            Sign in
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="grid gap-4" noValidate>
        <FormField id="name" label="Your name" error={errors.name?.message}>
          {(p) => <Input {...p} autoComplete="name" autoFocus {...form.register('name')} />}
        </FormField>
        <FormField id="email" label="Work email" error={errors.email?.message}>
          {(p) => (
            <Input {...p} type="email" autoComplete="email" readOnly={!!invitedEmail && !!invitationToken} {...form.register('email')} />
          )}
        </FormField>
        <FormField id="password" label="Password" hint="At least 10 characters." error={errors.password?.message}>
          {(p) => <Input {...p} type="password" autoComplete="new-password" {...form.register('password')} />}
        </FormField>
        {!invitationToken && (
          <FormField id="organizationName" label="Organization name" error={errors.organizationName?.message}>
            {(p) => <Input {...p} autoComplete="organization" {...form.register('organizationName')} />}
          </FormField>
        )}
        {formError && (
          <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {formError}
          </p>
        )}
        <Button type="submit" disabled={form.formState.isSubmitting} className="w-full">
          {form.formState.isSubmitting && <Loader2 className="animate-spin" />}
          Create account
        </Button>
      </form>
    </AuthCard>
  );
}

export default function RegisterPage() {
  return (
    <Suspense>
      <RegisterForm />
    </Suspense>
  );
}
