'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Loader2, MailCheck } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ORG_ROLE_LABELS, type InvitationLookupResponse, type MeResponse } from '@xy/shared';
import { Badge } from '@xy/ui/components/badge';
import { Button } from '@xy/ui/components/button';
import { Skeleton } from '@xy/ui/components/skeleton';
import { toast } from 'sonner';
import { AuthCard } from '@/components/common/auth-card';
import { ErrorState } from '@/components/common/states';
import { api, apiRequest, errorMessage } from '@/lib/api-client';
import { formatDate } from '@/lib/format';
import { qk } from '@/lib/query-keys';
import { useSession } from '@/lib/session-store';

export default function InvitePage() {
  const { token } = useParams<{ token: string }>();
  const router = useRouter();
  const status = useSession((s) => s.status);
  const user = useSession((s) => s.user);

  const lookup = useQuery({
    queryKey: qk.invitationLookup(token),
    queryFn: () =>
      apiRequest<InvitationLookupResponse>('/v1/invitations/lookup', { query: { token }, auth: false, org: false }),
    retry: false,
  });

  const accept = useMutation({
    mutationFn: () => api.post<MeResponse>('/v1/invitations/accept', { token }, { org: false }),
    onSuccess: (me) => {
      const before = new Set(useSession.getState().memberships.map((m) => m.organizationId));
      const joined = me.memberships.find((m) => !before.has(m.organizationId));
      useSession.getState().setMe(me);
      if (joined) useSession.getState().setActiveOrganization(joined.organizationId);
      toast.success(`You joined ${lookup.data?.organizationName ?? 'the organization'}`);
      router.replace('/');
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  if (lookup.isPending || status === 'loading') {
    return (
      <AuthCard title="Invitation">
        <div className="space-y-3">
          <Skeleton className="h-5 w-2/3" />
          <Skeleton className="h-5 w-1/2" />
          <Skeleton className="h-9 w-full" />
        </div>
      </AuthCard>
    );
  }

  if (lookup.isError) {
    return (
      <AuthCard title="Invitation">
        <ErrorState error={lookup.error} title="This invitation is not valid" />
        <Button asChild variant="outline" className="mt-4 w-full">
          <Link href="/login">Go to sign in</Link>
        </Button>
      </AuthCard>
    );
  }

  const inv = lookup.data;
  const emailMismatch = !!user && user.email.toLowerCase() !== inv.email.toLowerCase();

  return (
    <AuthCard title={`Join ${inv.organizationName}`} description="You have been invited to an XY AI organization.">
      <div className="mb-5 flex items-start gap-3 rounded-lg border bg-muted/30 p-3">
        <MailCheck className="mt-0.5 size-4 text-muted-foreground" />
        <div className="text-sm">
          <p>
            <span className="font-medium">{inv.email}</span> as <Badge variant="accent">{ORG_ROLE_LABELS[inv.role]}</Badge>
          </p>
          <p className="mt-1 text-xs text-muted-foreground">Expires {formatDate(inv.expiresAt)}</p>
        </div>
      </div>
      {status === 'authenticated' ? (
        emailMismatch ? (
          <p className="rounded-md bg-warning/15 px-3 py-2 text-sm">
            You are signed in as <span className="font-medium">{user?.email}</span>. This invitation is for{' '}
            <span className="font-medium">{inv.email}</span>. Sign out and sign in with the invited email to accept it.
          </p>
        ) : (
          <Button className="w-full" disabled={accept.isPending} onClick={() => accept.mutate()}>
            {accept.isPending && <Loader2 className="animate-spin" />}
            Accept invitation
          </Button>
        )
      ) : (
        <div className="grid gap-2">
          <Button asChild className="w-full">
            <Link href={`/register?invite=${encodeURIComponent(token)}&email=${encodeURIComponent(inv.email)}`}>
              Create an account
            </Link>
          </Button>
          <Button asChild variant="outline" className="w-full">
            <Link href={`/login?next=${encodeURIComponent(`/invite/${token}`)}`}>I already have an account</Link>
          </Button>
        </div>
      )}
    </AuthCard>
  );
}
