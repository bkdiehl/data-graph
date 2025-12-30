import { type ReactNode } from 'react';
import { FormStoreContext } from './form-store';
import type { FormState } from './useFormBuilder';

interface FormBuilderProviderProps {
  children: ReactNode;
  formState: FormState;
}

// =============================================================================
// Components
// =============================================================================

/**
 * Provider component that wraps form content and provides form state to children.
 * Use with useFormBuilder hook.
 *
 * @example
 * ```tsx
 * const formState = useFormBuilder({
 *   schema: mySchema,
 *   initialValues: { prompt: '' },
 *   storageKey: 'my-form',
 * });
 *
 * return (
 *   <FormBuilderProvider formState={formState}>
 *     <RenderElements elements={formState.schema.schema} />
 *   </FormBuilderProvider>
 * );
 * ```
 */
export function FormBuilderProvider({ children, formState }: FormBuilderProviderProps) {
  if (!formState.store) {
    return null;
  }

  return <FormStoreContext.Provider value={formState.store}>{children}</FormStoreContext.Provider>;
}
