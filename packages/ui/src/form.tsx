import { useState } from 'preact/hooks';
import type { InputHTMLAttributes } from 'preact';
import type { z } from 'zod';
import { fieldErrors } from '@cdfg/shared/signup.js';
import type { ApiResult } from './host.js';

/**
 * Small form helpers for the sign-up steps. Values live in component state only (DESIGN §20).
 * Validation uses the same zod schemas as the server: a field is checked when it loses focus,
 * and the whole step when it is submitted; server field errors are shown the same way.
 */

export type FormValues = Record<string, string | boolean>;

export interface Form<S extends z.ZodObject> {
  values: FormValues;
  errors: Record<string, string>;
  set: (name: string, value: string | boolean) => void;
  /** Validates one field (on blur). */
  check: (name: string) => void;
  /** Validates everything; returns the parsed values, or undefined and focuses the first error. */
  validate: () => z.output<S> | undefined;
  setErrors: (errors: Record<string, string>) => void;
}

export function focusFirstError(): void {
  setTimeout(() => document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);
}

export function useForm<S extends z.ZodObject>(schema: S, initial: FormValues): Form<S> {
  const [values, setValues] = useState<FormValues>(initial);
  const [errors, setErrorsState] = useState<Record<string, string>>({});

  const fieldError = (name: string, value: unknown): string | undefined => {
    const field = schema.shape[name] as z.ZodType | undefined;
    const result = field?.safeParse(value);
    return result && !result.success
      ? (result.error.issues[0]?.message ?? 'Check this')
      : undefined;
  };

  const setError = (name: string, message: string | undefined) =>
    setErrorsState((current) => {
      const others = Object.fromEntries(Object.entries(current).filter(([key]) => key !== name));
      return message ? { ...others, [name]: message } : others;
    });

  return {
    values,
    errors,
    set(name, value) {
      setValues((current) => ({ ...current, [name]: value }));
      // Once a field shows an error, re-check it as the user fixes it.
      if (errors[name]) setError(name, fieldError(name, value));
    },
    check(name) {
      setError(name, fieldError(name, values[name]));
    },
    validate() {
      const result = schema.safeParse(values);
      if (result.success) {
        setErrorsState({});
        return result.data;
      }
      setErrorsState(fieldErrors(result.error));
      focusFirstError();
      return undefined;
    },
    setErrors(next) {
      setErrorsState(next);
      focusFirstError();
    },
  };
}

/** The input attributes the sign-up fields use. */
interface InputProps {
  type?: 'text' | 'email' | 'password' | 'tel';
  autoComplete?: string;
  inputMode?: 'text' | 'tel' | 'numeric' | 'decimal' | 'email';
  maxLength?: number;
}

interface FieldProps<S extends z.ZodObject> extends InputProps {
  form: Form<S>;
  name: string;
  label: string;
  hint?: string;
}

/** A labelled text input with its hint and inline error, wired for screen readers. */
export function TextField<S extends z.ZodObject>({
  form,
  name,
  label,
  hint,
  ...input
}: FieldProps<S>) {
  const id = `f-${name}`;
  const error = form.errors[name];
  const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ');
  // Preact 11 types <input> attributes as a union keyed on `type`, which a `type` chosen by the
  // caller can't narrow; the attributes here are all valid for every text-like type.
  const attributes = {
    ...input,
    id,
    name,
    value: String(form.values[name] ?? ''),
    onInput: (e: Event) => form.set(name, (e.currentTarget as HTMLInputElement).value),
    onBlur: () => form.check(name),
    ...invalidProps(error, describedBy),
  } as unknown as InputHTMLAttributes<HTMLInputElement>;
  return (
    <div class="field">
      <label for={id}>{label}</label>
      <input {...attributes} />
      {hint && (
        <p class="hint" id={`${id}-hint`}>
          {hint}
        </p>
      )}
      {error && (
        <p class="field-error" id={`${id}-error`}>
          {error}
        </p>
      )}
    </div>
  );
}

/** aria-invalid / aria-describedby, present only when they apply (strict optional props). */
export function invalidProps(
  error: string | undefined,
  describedBy: string,
): { 'aria-invalid'?: 'true'; 'aria-describedby'?: string } {
  return {
    ...(error ? { 'aria-invalid': 'true' as const } : {}),
    ...(describedBy ? { 'aria-describedby': describedBy } : {}),
  };
}

export const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Runs `work` but takes at least `ms`, so a simulated step stays visible in the demo. */
export async function atLeast<T>(ms: number, work: Promise<T>): Promise<T> {
  const [result] = await Promise.all([work, wait(ms)]);
  return result;
}

/** What went wrong with an API call, in words for the customer (field errors go by the fields). */
export function problemFor(res: Pick<ApiResult<unknown>, 'status'>): string {
  if (res.status === 0) {
    return "We couldn't reach CD Financial Group. Check your connection and try again.";
  }
  if (res.status === 401) {
    return 'This form has timed out. Ask Claude to open it again to start over.';
  }
  if (res.status === 404) return 'This account is no longer available. Please start again.';
  return 'Something went wrong. Please try again.';
}
