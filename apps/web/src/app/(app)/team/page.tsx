'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link2, Loader2, LogOut, MailPlus, UserMinus, Users } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import type { z } from 'zod';
import {
  createInvitationBody,
  ORG_ROLE_LABELS,
  ORG_ROLES,
  type CreateInvitationResponse,
  type MeResponse,
  type MemberDto,
  type OrgRole,
} from '@xy/shared';
import { canAssignRole, canRemoveMember } from '@xy/permissions';
import { Avatar, AvatarFallback } from '@xy/ui/components/avatar';
import { Badge } from '@xy/ui/components/badge';
import { Button } from '@xy/ui/components/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@xy/ui/components/dialog';
import { FormField } from '@xy/ui/components/form-field';
import { Input } from '@xy/ui/components/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@xy/ui/components/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@xy/ui/components/table';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { CopyButton } from '@/components/common/copy-button';
import { Page, PageHeader, SectionTitle } from '@/components/common/page';
import { EmptyState, ErrorState, NoAccess, TableSkeleton } from '@/components/common/states';
import { useCan, useOrgId } from '@/hooks/use-permission';
import { api, errorMessage } from '@/lib/api-client';
import { formatDate, formatRelative, initials } from '@/lib/format';
import { useInvitations, useMembers } from '@/lib/queries';
import { qk } from '@/lib/query-keys';
import { useActiveMembership, useSession } from '@/lib/session-store';

const ROLE_DESCRIPTIONS: Record<OrgRole, string> = {
  OWNER: 'Full control, including deleting the organization',
  ADMIN: 'Manages members, providers, models, keys and settings',
  DEVELOPER: 'Chat, API keys, and building agents and tools',
  AGENT_MANAGER: 'Chat, and manages agents and knowledge bases',
  MEMBER: 'Uses AI chat and published agents',
  VIEWER: 'Read-only access to models and usage',
};

function InviteDialog({ open, onOpenChange, actorRole }: { open: boolean; onOpenChange: (o: boolean) => void; actorRole: OrgRole }) {
  const org = useOrgId();
  const queryClient = useQueryClient();
  const [link, setLink] = useState<string | null>(null);
  const assignable = ORG_ROLES.filter((r) => r !== 'OWNER' && canAssignRole(actorRole, null, r));
  const form = useForm<z.input<typeof createInvitationBody>, unknown, z.output<typeof createInvitationBody>>({
    resolver: zodResolver(createInvitationBody),
    defaultValues: { email: '', role: 'MEMBER' },
  });

  const close = (o: boolean) => {
    if (!o) {
      setLink(null);
      form.reset();
    }
    onOpenChange(o);
  };

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const res = await api.post<CreateInvitationResponse>('/v1/invitations', values);
      setLink(`${window.location.origin}/invite/${res.token}`);
      void queryClient.invalidateQueries({ queryKey: qk.invitations(org) });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  });

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{link ? 'Invitation created' : 'Invite a member'}</DialogTitle>
          <DialogDescription>
            {link
              ? 'Share this link with the invitee. It is shown only once and works for the invited email address only.'
              : 'Email delivery is not configured yet, so you will get a link to share.'}
          </DialogDescription>
        </DialogHeader>
        {link ? (
          <div className="grid gap-4">
            <div className="flex items-center gap-2 rounded-md border bg-muted/40 p-2">
              <code className="min-w-0 flex-1 truncate text-xs">{link}</code>
              <CopyButton value={link} label="Copy link" showLabel variant="outline" />
            </div>
            <DialogFooter>
              <Button onClick={() => close(false)}>Done</Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={onSubmit} className="grid gap-4" noValidate>
            <FormField id="inv-email" label="Email" error={form.formState.errors.email?.message}>
              {(p) => <Input {...p} type="email" autoFocus placeholder="colleague@company.com" {...form.register('email')} />}
            </FormField>
            <Controller
              control={form.control}
              name="role"
              render={({ field }) => (
                <FormField id="inv-role" label="Role" hint={ROLE_DESCRIPTIONS[field.value as OrgRole]}>
                  {(p) => (
                    <Select value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger id={p.id} className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {assignable.map((r) => (
                          <SelectItem key={r} value={r}>
                            {ORG_ROLE_LABELS[r]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </FormField>
              )}
            />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => close(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={form.formState.isSubmitting}>
                {form.formState.isSubmitting && <Loader2 className="animate-spin" />}
                Create invitation
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

export default function TeamPage() {
  const canRead = useCan('members:read');
  const canManage = useCan('members:manage');
  const membership = useActiveMembership();
  const actorRole = membership?.role ?? 'VIEWER';
  const org = useOrgId();
  const router = useRouter();
  const queryClient = useQueryClient();
  const members = useMembers(canRead);
  const invitations = useInvitations(canManage);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [removing, setRemoving] = useState<MemberDto | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);

  const changeRole = useMutation({
    mutationFn: ({ id, role }: { id: string; role: OrgRole }) => api.patch<MemberDto>(`/v1/members/${id}`, { role }),
    onSuccess: (m) => {
      toast.success(`${m.name} is now ${ORG_ROLE_LABELS[m.role]}`);
      void queryClient.invalidateQueries({ queryKey: qk.members(org) });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  if (!canRead) {
    return (
      <Page>
        <PageHeader title="Team Members" />
        <NoAccess what="team members" />
      </Page>
    );
  }

  const list = members.data ?? [];

  return (
    <Page>
      <PageHeader
        title="Team Members"
        description="People in this organization and what they can do."
        actions={
          canManage && (
            <Button size="sm" onClick={() => setInviteOpen(true)}>
              <MailPlus /> Invite member
            </Button>
          )
        }
      />

      {members.isError ? (
        <ErrorState error={members.error} onRetry={() => void members.refetch()} />
      ) : (
        <div className="rounded-lg border bg-card shadow-xs">
          {members.isPending ? (
            <TableSkeleton rows={3} cols={3} />
          ) : list.length === 0 ? (
            <EmptyState className="m-4" icon={Users} title="No members" />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Member</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Joined</TableHead>
                  <TableHead className="w-10">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.map((m) => {
                  const options = ORG_ROLES.filter((r) => r === m.role || canAssignRole(actorRole, m.role, r));
                  const editable = !m.isCurrentUser && options.length > 1;
                  return (
                    <TableRow key={m.id}>
                      <TableCell>
                        <div className="flex items-center gap-2.5">
                          <Avatar className="size-7">
                            <AvatarFallback>{initials(m.name)}</AvatarFallback>
                          </Avatar>
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium">
                              {m.name} {m.isCurrentUser && <span className="font-normal text-muted-foreground">(you)</span>}
                            </p>
                            <p className="truncate text-xs text-muted-foreground">{m.email}</p>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        {editable ? (
                          <Select value={m.role} onValueChange={(role) => changeRole.mutate({ id: m.id, role: role as OrgRole })}>
                            <SelectTrigger size="sm" className="w-40" aria-label={`Role for ${m.name}`}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {options.map((r) => (
                                <SelectItem key={r} value={r}>
                                  {ORG_ROLE_LABELS[r]}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        ) : (
                          <Badge variant={m.role === 'OWNER' ? 'accent' : 'secondary'}>{ORG_ROLE_LABELS[m.role]}</Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">{formatDate(m.createdAt)}</TableCell>
                      <TableCell>
                        {m.isCurrentUser ? (
                          <Button variant="ghost" size="xs" onClick={() => setRemoving(m)}>
                            <LogOut /> Leave
                          </Button>
                        ) : (
                          canRemoveMember(actorRole, m.role) && (
                            <Button variant="ghost" size="icon-xs" aria-label={`Remove ${m.name}`} onClick={() => setRemoving(m)}>
                              <UserMinus />
                            </Button>
                          )
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </div>
      )}

      {canManage && (
        <section className="mt-8">
          <SectionTitle>Pending invitations</SectionTitle>
          <div className="rounded-lg border bg-card shadow-xs">
            {invitations.isPending ? (
              <TableSkeleton rows={2} cols={3} />
            ) : invitations.isError ? (
              <ErrorState className="m-4" error={invitations.error} onRetry={() => void invitations.refetch()} />
            ) : (invitations.data ?? []).length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">No pending invitations.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Email</TableHead>
                    <TableHead>Role</TableHead>
                    <TableHead>Invited</TableHead>
                    <TableHead>Expires</TableHead>
                    <TableHead className="w-10">
                      <span className="sr-only">Revoke</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {invitations.data!.map((i) => (
                    <TableRow key={i.id}>
                      <TableCell className="text-sm">{i.email}</TableCell>
                      <TableCell>
                        <Badge variant="secondary">{ORG_ROLE_LABELS[i.role]}</Badge>
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {formatRelative(i.createdAt)}
                        {i.invitedBy && ` by ${i.invitedBy.name}`}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">{formatDate(i.expiresAt)}</TableCell>
                      <TableCell>
                        <Button variant="ghost" size="xs" onClick={() => setRevoking(i.id)}>
                          <Link2 /> Revoke
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>
        </section>
      )}

      {canManage && <InviteDialog open={inviteOpen} onOpenChange={setInviteOpen} actorRole={actorRole} />}

      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={removing?.isCurrentUser ? 'Leave this organization?' : `Remove ${removing?.name ?? 'member'}?`}
        description={
          removing?.isCurrentUser
            ? 'You will lose access to its conversations, models and settings until someone invites you again.'
            : 'They lose access to this organization immediately.'
        }
        confirmLabel={removing?.isCurrentUser ? 'Leave organization' : 'Remove member'}
        destructive
        onConfirm={async () => {
          if (!removing) return;
          try {
            await api.delete(`/v1/members/${removing.id}`);
            if (removing.isCurrentUser) {
              const me = await api.get<MeResponse>('/v1/auth/me', { org: false });
              useSession.getState().setMe(me);
              queryClient.clear();
              toast.success('You left the organization');
              router.push('/');
            } else {
              toast.success(`Removed ${removing.name}`);
              void queryClient.invalidateQueries({ queryKey: qk.members(org) });
            }
          } catch (err) {
            toast.error(errorMessage(err));
            throw err;
          }
        }}
      />

      <ConfirmDialog
        open={!!revoking}
        onOpenChange={(o) => !o && setRevoking(null)}
        title="Revoke invitation?"
        description="The invitation link stops working immediately."
        confirmLabel="Revoke"
        destructive
        onConfirm={async () => {
          if (!revoking) return;
          try {
            await api.delete(`/v1/invitations/${revoking}`);
            toast.success('Invitation revoked');
            void queryClient.invalidateQueries({ queryKey: qk.invitations(org) });
          } catch (err) {
            toast.error(errorMessage(err));
            throw err;
          }
        }}
      />
    </Page>
  );
}
