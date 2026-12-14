'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Building2, Loader2, Lock, Plus, ScrollText, ShieldCheck } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import {
  changePasswordBody,
  ORG_ROLE_LABELS,
  type AuditLogDto,
  type MeResponse,
  type OrganizationDto,
  type UpdateOrganizationBody,
} from '@xy/shared';
import { Badge } from '@xy/ui/components/badge';
import { Button } from '@xy/ui/components/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@xy/ui/components/card';
import { FormField } from '@xy/ui/components/form-field';
import { Input } from '@xy/ui/components/input';
import { Label } from '@xy/ui/components/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@xy/ui/components/select';
import { Skeleton } from '@xy/ui/components/skeleton';
import { Switch } from '@xy/ui/components/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@xy/ui/components/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@xy/ui/components/tabs';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Page, PageHeader } from '@/components/common/page';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/common/states';
import { useSwitchOrganization } from '@/hooks/use-session-actions';
import { useCan } from '@/hooks/use-permission';
import { api, errorMessage } from '@/lib/api-client';
import { formatDate, formatDateTime } from '@/lib/format';
import { useAiModels, useAuditLogs, useOrganization } from '@/lib/queries';
import { qk } from '@/lib/query-keys';
import { useSession } from '@/lib/session-store';
import { useUi } from '@/lib/ui-store';

const TABS = ['organization', 'audit', 'account'] as const;
type Tab = (typeof TABS)[number];
const NO_DEFAULT = '__none__';

export default function SettingsPage() {
  return (
    <Suspense fallback={null}>
      <Settings />
    </Suspense>
  );
}

function Settings() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const canAudit = useCan('audit:read');
  const raw = params.get('tab');
  const tab: Tab = TABS.includes(raw as Tab) && (raw !== 'audit' || canAudit) ? (raw as Tab) : 'organization';

  return (
    <Page>
      <PageHeader title="Settings" description="Organization configuration, data privacy, audit trail and your account." />
      <Tabs value={tab} onValueChange={(v) => router.replace(v === 'organization' ? pathname : `${pathname}?tab=${v}`, { scroll: false })}>
        <TabsList>
          <TabsTrigger value="organization">Organization</TabsTrigger>
          {canAudit && <TabsTrigger value="audit">Audit log</TabsTrigger>}
          <TabsTrigger value="account">Account</TabsTrigger>
        </TabsList>
        <TabsContent value="organization" className="mt-6">
          <OrganizationSettings />
        </TabsContent>
        {canAudit && (
          <TabsContent value="audit" className="mt-6">
            <AuditLog />
          </TabsContent>
        )}
        <TabsContent value="account" className="mt-6">
          <AccountSettings />
        </TabsContent>
      </Tabs>
    </Page>
  );
}

/* ------------------------------------------------------------------ Organization */

const orgForm = z.object({
  name: z.string().trim().min(2, 'At least 2 characters').max(100),
  defaultModelId: z.string(),
  retentionDays: z
    .string()
    .trim()
    .refine((v) => v === '' || (/^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 3650), 'Enter 1–3650 days, or leave empty'),
});
type OrgFormIn = z.input<typeof orgForm>;
type OrgFormOut = z.output<typeof orgForm>;

function toFormValues(org: OrganizationDto): OrgFormIn {
  return {
    name: org.name,
    defaultModelId: org.settings.defaultModelId ?? NO_DEFAULT,
    retentionDays: org.settings.conversationRetentionDays?.toString() ?? '',
  };
}

function useUpdateOrganization() {
  const queryClient = useQueryClient();
  const orgId = useSession((s) => s.activeOrganizationId);
  return useMutation({
    mutationFn: (body: UpdateOrganizationBody) => api.patch<OrganizationDto>('/v1/organizations/current', body),
    onSuccess: async (org, body) => {
      queryClient.setQueryData(qk.organization(orgId), org);
      if (body.allowExternalProviders !== undefined) {
        // Model and provider usability depends on this setting.
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: qk.models(orgId) }),
          queryClient.invalidateQueries({ queryKey: qk.providers(orgId) }),
        ]);
      }
      if (body.name !== undefined) {
        // Organization names shown in the switcher come from the session.
        const me = await api.get<MeResponse>('/v1/auth/me', { org: false }).catch(() => null);
        if (me) useSession.getState().setMe(me);
      }
    },
  });
}

function OrganizationSettings() {
  const organization = useOrganization();
  const canUpdate = useCan('org:update');

  if (organization.isPending) {
    return (
      <div className="grid gap-6">
        <Skeleton className="h-64" />
        <Skeleton className="h-40" />
      </div>
    );
  }
  if (organization.isError) return <ErrorState error={organization.error} onRetry={() => void organization.refetch()} />;
  const org = organization.data;

  return (
    <div className="grid gap-6">
      <GeneralCard org={org} canUpdate={canUpdate} />
      <PrivacyCard org={org} canUpdate={canUpdate} />
    </div>
  );
}

function GeneralCard({ org, canUpdate }: { org: OrganizationDto; canUpdate: boolean }) {
  const update = useUpdateOrganization();
  const models = useAiModels({ capability: 'chat' });
  const form = useForm<OrgFormIn, unknown, OrgFormOut>({
    resolver: zodResolver(orgForm),
    defaultValues: toFormValues(org),
  });
  const { reset } = form;
  useEffect(() => {
    reset(toFormValues(org));
  }, [org, reset]);

  const onSubmit = form.handleSubmit(async (v) => {
    const body: UpdateOrganizationBody = {};
    if (v.name !== org.name) body.name = v.name;
    const defaultModelId = v.defaultModelId === NO_DEFAULT ? null : v.defaultModelId;
    if (defaultModelId !== org.settings.defaultModelId) body.defaultModelId = defaultModelId;
    const retention = v.retentionDays === '' ? null : Number(v.retentionDays);
    if (retention !== org.settings.conversationRetentionDays) body.conversationRetentionDays = retention;
    if (Object.keys(body).length === 0) return;
    try {
      await update.mutateAsync(body);
      toast.success('Organization settings saved');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  });

  const chatModels = models.data ?? [];
  const currentDefaultMissing =
    !!org.settings.defaultModelId && !models.isPending && !chatModels.some((m) => m.id === org.settings.defaultModelId);

  return (
    <Card>
      <form onSubmit={onSubmit} noValidate>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Building2 className="size-4 text-muted-foreground" aria-hidden /> General
          </CardTitle>
          <CardDescription>
            Slug <span className="font-mono">{org.slug}</span> · {org.memberCount} {org.memberCount === 1 ? 'member' : 'members'} · created{' '}
            {formatDate(org.createdAt)} · your role: {ORG_ROLE_LABELS[org.role]}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-5 sm:grid-cols-2">
          <FormField id="org-name" label="Organization name" error={form.formState.errors.name?.message} className="sm:col-span-2">
            {(p) => <Input {...p} disabled={!canUpdate} {...form.register('name')} />}
          </FormField>

          <FormField
            id="org-default-model"
            label="Default model"
            hint={
              currentDefaultMissing
                ? 'The current default model is no longer available. Choose another one.'
                : 'Used for new conversations and API requests that do not name a model.'
            }
          >
            {(p) => (
              <Controller
                control={form.control}
                name="defaultModelId"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange} disabled={!canUpdate || models.isPending}>
                    <SelectTrigger {...p} className="w-full">
                      <SelectValue placeholder={models.isPending ? 'Loading models…' : 'Choose a model'} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_DEFAULT}>No default (first available model)</SelectItem>
                      {currentDefaultMissing && (
                        <SelectItem value={org.settings.defaultModelId!} disabled>
                          Unavailable model
                        </SelectItem>
                      )}
                      {chatModels.map((m) => (
                        <SelectItem key={m.id} value={m.id} disabled={!m.usable && m.id !== field.value}>
                          <span className="truncate">{m.displayName}</span>
                          <span className="ml-1 text-xs text-muted-foreground">
                            {m.isSelfHosted ? 'self-hosted' : m.providerName}
                            {!m.usable && ` · ${m.unusableReason ?? 'unavailable'}`}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            )}
          </FormField>

          <FormField
            id="org-retention"
            label="Conversation retention (days)"
            error={form.formState.errors.retentionDays?.message}
            hint="Conversations with no activity for longer than this are deleted automatically. Leave empty to keep them."
          >
            {(p) => (
              <Input {...p} inputMode="numeric" placeholder="Keep indefinitely" disabled={!canUpdate} {...form.register('retentionDays')} />
            )}
          </FormField>
        </CardContent>
        {canUpdate ? (
          <CardFooter className="justify-end gap-2 border-t pt-4">
            <Button type="button" variant="ghost" disabled={!form.formState.isDirty || form.formState.isSubmitting} onClick={() => reset(toFormValues(org))}>
              Discard
            </Button>
            <Button type="submit" disabled={!form.formState.isDirty || form.formState.isSubmitting}>
              {form.formState.isSubmitting && <Loader2 className="animate-spin" />}
              Save changes
            </Button>
          </CardFooter>
        ) : (
          <CardFooter className="border-t pt-4 text-xs text-muted-foreground">Only owners and admins can change these settings.</CardFooter>
        )}
      </form>
    </Card>
  );
}

function PrivacyCard({ org, canUpdate }: { org: OrganizationDto; canUpdate: boolean }) {
  const update = useUpdateOrganization();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const allowed = org.settings.allowExternalProviders;

  const setAllowed = async (value: boolean) => {
    try {
      await update.mutateAsync({ allowExternalProviders: value });
      toast.success(value ? 'External providers allowed' : 'Requests now stay on self-hosted models');
    } catch (err) {
      toast.error(errorMessage(err));
      throw err;
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck className="size-4 text-muted-foreground" aria-hidden /> Data privacy
        </CardTitle>
        <CardDescription>Controls whether this organization&apos;s data may be sent to third-party AI providers.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div className="flex items-start justify-between gap-4 rounded-md border p-4">
          <div className="min-w-0">
            <Label htmlFor="allow-external" className="text-sm font-medium">
              Allow external AI providers
            </Label>
            <p className="mt-1 text-sm text-muted-foreground">
              {allowed
                ? 'Members can use models hosted by external providers such as OpenAI, Anthropic, Gemini, DeepSeek or OpenRouter. Prompts, conversation history and attached context are sent to the provider that serves each request.'
                : 'Only self-hosted models are used. Prompts and conversation history never leave infrastructure you or the platform operator control. Models from external providers are shown as unavailable.'}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2 pt-0.5">
            <Badge variant={allowed ? 'warning' : 'success'}>{allowed ? 'External allowed' : 'Self-hosted only'}</Badge>
            <Switch
              id="allow-external"
              checked={allowed}
              disabled={!canUpdate || update.isPending}
              onCheckedChange={(v) => {
                if (v) setConfirmOpen(true);
                else void setAllowed(false).catch(() => undefined);
              }}
            />
          </div>
        </div>
        <p className="flex items-start gap-2 text-xs text-muted-foreground">
          <Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          Provider credentials are encrypted at rest and never returned by the API. Changes to this setting are recorded in the audit log.
        </p>
      </CardContent>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Allow external AI providers?"
        description="Requests routed to external models will send prompts, conversation history and any context you include to that provider, under its own terms and data retention policies. Self-hosted models are unaffected."
        confirmLabel="Allow external providers"
        onConfirm={() => setAllowed(true)}
      />
    </Card>
  );
}

/* ------------------------------------------------------------------ Audit log */

const ACTOR_LABEL: Record<AuditLogDto['actorType'], string> = { USER: 'User', API_KEY: 'API key', SYSTEM: 'System' };

function AuditLog() {
  const logs = useAuditLogs();
  const rows = logs.data?.pages.flatMap((p) => p.data) ?? [];

  if (logs.isPending) {
    return (
      <div className="rounded-lg border bg-card shadow-xs">
        <TableSkeleton rows={6} cols={4} />
      </div>
    );
  }
  if (logs.isError) return <ErrorState error={logs.error} onRetry={() => void logs.refetch()} />;
  if (rows.length === 0) {
    return (
      <EmptyState
        icon={ScrollText}
        title="No audit events yet"
        description="Security-relevant changes such as sign-ins, role changes, provider and API key changes are recorded here."
      />
    );
  }

  return (
    <div className="rounded-lg border bg-card shadow-xs">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Time</TableHead>
            <TableHead>Actor</TableHead>
            <TableHead>Action</TableHead>
            <TableHead>Target</TableHead>
            <TableHead>Details</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => {
            const hasMeta = Object.keys(r.metadata).length > 0;
            return (
              <TableRow key={r.id} className="align-top">
                <TableCell className="text-xs whitespace-nowrap text-muted-foreground">{formatDateTime(r.createdAt)}</TableCell>
                <TableCell className="max-w-48">
                  <p className="truncate text-sm">{r.actorName ?? ACTOR_LABEL[r.actorType]}</p>
                  <p className="text-xs text-muted-foreground">
                    {ACTOR_LABEL[r.actorType]}
                    {r.ipAddress && ` · ${r.ipAddress}`}
                  </p>
                </TableCell>
                <TableCell>
                  <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{r.action}</code>
                </TableCell>
                <TableCell className="max-w-48 text-xs text-muted-foreground">
                  {r.targetType ? (
                    <>
                      <span>{r.targetType}</span>
                      {r.targetId && (
                        <span className="block truncate font-mono" title={r.targetId}>
                          {r.targetId}
                        </span>
                      )}
                    </>
                  ) : (
                    '—'
                  )}
                </TableCell>
                <TableCell className="max-w-72">
                  {hasMeta ? (
                    <details className="text-xs">
                      <summary className="cursor-pointer text-muted-foreground select-none hover:text-foreground">View</summary>
                      <pre className="mt-1 max-h-48 overflow-auto rounded bg-muted p-2 font-mono text-[11px] whitespace-pre-wrap">
                        {JSON.stringify(r.metadata, null, 2)}
                      </pre>
                    </details>
                  ) : (
                    <span className="text-xs text-muted-foreground">—</span>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {logs.hasNextPage && (
        <div className="flex justify-center border-t p-2">
          <Button variant="ghost" size="sm" onClick={() => void logs.fetchNextPage()} disabled={logs.isFetchingNextPage}>
            {logs.isFetchingNextPage && <Loader2 className="animate-spin" />}
            Load more
          </Button>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ Account */

const passwordForm = changePasswordBody
  .extend({ confirmPassword: z.string() })
  .refine((v) => v.newPassword === v.confirmPassword, { path: ['confirmPassword'], message: 'Passwords do not match' })
  .refine((v) => v.newPassword !== v.currentPassword, { path: ['newPassword'], message: 'Choose a different password' });
type PasswordIn = z.input<typeof passwordForm>;
type PasswordOut = z.output<typeof passwordForm>;

function AccountSettings() {
  const user = useSession((s) => s.user);
  const memberships = useSession((s) => s.memberships);
  const activeId = useSession((s) => s.activeOrganizationId);
  const switchOrg = useSwitchOrganization();
  const openCreateOrg = useUi((s) => s.setCreateOrgOpen);

  const form = useForm<PasswordIn, unknown, PasswordOut>({
    resolver: zodResolver(passwordForm),
    defaultValues: { currentPassword: '', newPassword: '', confirmPassword: '' },
  });
  const onSubmit = form.handleSubmit(async ({ currentPassword, newPassword }) => {
    try {
      await api.post('/v1/auth/change-password', { currentPassword, newPassword }, { org: false });
      form.reset();
      toast.success('Password changed. Your other sessions were signed out.');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  });

  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Profile</CardTitle>
          <CardDescription>Your account is shared across all organizations you belong to.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div>
            <p className="text-xs text-muted-foreground">Name</p>
            <p className="text-sm font-medium">{user?.name ?? '—'}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Email</p>
            <p className="text-sm font-medium break-all">{user?.email ?? '—'}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Member since</p>
            <p className="text-sm">{formatDate(user?.createdAt)}</p>
          </div>
          {user?.platformRole === 'SUPER_ADMIN' && (
            <div>
              <p className="text-xs text-muted-foreground">Platform role</p>
              <Badge variant="accent" className="mt-0.5">
                Super admin
              </Badge>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <form onSubmit={onSubmit} noValidate>
          <CardHeader>
            <CardTitle>Change password</CardTitle>
            <CardDescription>Changing your password signs out every other session.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:max-w-md">
            <FormField id="current-password" label="Current password" error={form.formState.errors.currentPassword?.message}>
              {(p) => <Input {...p} type="password" autoComplete="current-password" {...form.register('currentPassword')} />}
            </FormField>
            <FormField
              id="new-password"
              label="New password"
              hint="At least 10 characters."
              error={form.formState.errors.newPassword?.message}
            >
              {(p) => <Input {...p} type="password" autoComplete="new-password" {...form.register('newPassword')} />}
            </FormField>
            <FormField id="confirm-password" label="Confirm new password" error={form.formState.errors.confirmPassword?.message}>
              {(p) => <Input {...p} type="password" autoComplete="new-password" {...form.register('confirmPassword')} />}
            </FormField>
          </CardContent>
          <CardFooter className="justify-end border-t pt-4">
            <Button type="submit" disabled={form.formState.isSubmitting}>
              {form.formState.isSubmitting && <Loader2 className="animate-spin" />}
              Update password
            </Button>
          </CardFooter>
        </form>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Organizations</CardTitle>
          <CardDescription>Organizations you are a member of. Data is fully isolated between them.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-2">
          {memberships.map((m) => (
            <div key={m.organizationId} className="flex items-center justify-between gap-3 rounded-md border px-3 py-2">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{m.organizationName}</p>
                <p className="text-xs text-muted-foreground">{ORG_ROLE_LABELS[m.role]}</p>
              </div>
              {m.organizationId === activeId ? (
                <Badge variant="secondary">Current</Badge>
              ) : (
                <Button variant="outline" size="sm" onClick={() => switchOrg(m.organizationId)}>
                  Switch
                </Button>
              )}
            </div>
          ))}
        </CardContent>
        <CardFooter className="border-t pt-4">
          <Button variant="outline" size="sm" onClick={() => openCreateOrg(true)}>
            <Plus /> Create organization
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}
