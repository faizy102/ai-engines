'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { createOrganizationBody, type MeResponse, type OrganizationDto } from '@xy/shared';
import { Button } from '@xy/ui/components/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@xy/ui/components/dialog';
import { FormField } from '@xy/ui/components/form-field';
import { Input } from '@xy/ui/components/input';
import type { z } from 'zod';
import { api, errorMessage } from '@/lib/api-client';
import { useSession } from '@/lib/session-store';
import { useUi } from '@/lib/ui-store';

export function CreateOrganizationForm({ onDone }: { onDone?: () => void }) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const form = useForm<z.input<typeof createOrganizationBody>, unknown, z.output<typeof createOrganizationBody>>({
    resolver: zodResolver(createOrganizationBody),
    defaultValues: { name: '' },
  });
  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const org = await api.post<OrganizationDto>('/v1/organizations', values, { org: false });
      const me = await api.get<MeResponse>('/v1/auth/me', { org: false });
      useSession.getState().setMe(me);
      useSession.getState().setActiveOrganization(org.id);
      queryClient.clear();
      toast.success(`Created ${org.name}`);
      onDone?.();
      router.push('/');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  });
  return (
    <form onSubmit={onSubmit} className="grid gap-4" noValidate>
      <FormField id="org-name" label="Organization name" error={form.formState.errors.name?.message}>
        {(p) => <Input {...p} autoFocus placeholder="Acme Inc." {...form.register('name')} />}
      </FormField>
      <DialogFooter>
        <Button type="submit" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting && <Loader2 className="animate-spin" />}
          Create organization
        </Button>
      </DialogFooter>
    </form>
  );
}

export function CreateOrganizationDialog() {
  const open = useUi((s) => s.createOrgOpen);
  const setOpen = useUi((s) => s.setCreateOrgOpen);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Create organization</DialogTitle>
          <DialogDescription>Organizations isolate members, models, conversations, keys and usage.</DialogDescription>
        </DialogHeader>
        <CreateOrganizationForm onDone={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}
