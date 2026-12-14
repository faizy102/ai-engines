'use client';
import { Check, Copy } from 'lucide-react';
import { Button, type ButtonProps } from '@xy/ui/components/button';
import { useCopy } from '@/hooks/use-copy';

export function CopyButton({
  value,
  label = 'Copy',
  showLabel = false,
  size = 'icon-xs',
  variant = 'ghost',
  className,
}: {
  value: string;
  label?: string;
  showLabel?: boolean;
  size?: ButtonProps['size'];
  variant?: ButtonProps['variant'];
  className?: string;
}) {
  const { copied, copy } = useCopy();
  return (
    <Button
      type="button"
      variant={variant}
      size={showLabel ? 'sm' : size}
      className={className}
      onClick={() => void copy(value)}
      aria-label={copied ? 'Copied' : label}
      title={copied ? 'Copied' : label}
    >
      {copied ? <Check className="text-success" /> : <Copy />}
      {showLabel && (copied ? 'Copied' : label)}
    </Button>
  );
}
