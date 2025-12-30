import { useRef } from 'react';
import { createFormStore, type FormStore, type FormStoreOptions } from './form-store';
import type { FormSchema } from './types';

// =============================================================================
// Types
// =============================================================================

export interface UseFormBuilderOptions {
  /** Form schema defining controls, layout, and sections */
  schema: FormSchema | null;
  /** Fallback values when nothing else exists (lowest priority) */
  initialValues?: Record<string, unknown>;
  /** Values that override localStorage (highest priority) */
  defaultValues?: Record<string, unknown>;
  /**
   * Key prefix for localStorage persistence.
   * Only controls in named groups will be persisted.
   */
  storageKey?: string;
}

export interface FormState {
  /** The Zustand store instance (null if no schema) */
  store: FormStore | null;
  /** The current schema */
  schema: FormSchema | null;
  /** Storage key for persistence */
  storageKey?: string;
}

// =============================================================================
// Hook
// =============================================================================

/**
 * Hook for creating and managing form state.
 * Returns a FormState object that can be passed to useFormRouter and FormBuilderProvider.
 *
 * @example
 * ```tsx
 * const formState = useFormBuilder({
 *   schema: myFormSchema,
 *   initialValues: { prompt: '' },
 *   storageKey: 'my-form',
 * });
 *
 * // Pass to router to enable form switching
 * const { activeForm } = useFormRouter({ router, formState });
 *
 * // Pass to provider to render the form
 * return (
 *   <FormBuilderProvider formState={formState}>
 *     <RenderElements elements={activeForm.schema} />
 *   </FormBuilderProvider>
 * );
 * ```
 */
export function useFormBuilder({
  schema,
  initialValues,
  defaultValues,
  storageKey,
}: UseFormBuilderOptions): FormState {
  const storeRef = useRef<FormStore | null>(null);
  const schemaRef = useRef<FormSchema | null>(null);

  // Create or recreate store when schema changes
  if (schema && schema !== schemaRef.current) {
    storeRef.current = createFormStore(schema, { initialValues, defaultValues, storageKey });
    schemaRef.current = schema;
  }

  // Handle null schema
  if (!schema && storeRef.current) {
    storeRef.current = null;
    schemaRef.current = null;
  }

  return {
    store: storeRef.current,
    schema,
    storageKey,
  };
}
