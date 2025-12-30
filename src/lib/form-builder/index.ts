// =============================================================================
// Form Builder Library
//
// A generic, reusable form builder system with Zustand state management.
// =============================================================================

// Types
export type {
  // Base types for extending
  BaseInput,
  BaseLayout,
  // Type utilities
  InferFormValues,
  InputNameOf,
  LayoutNameOf,
  GetInputOf,
  GetLayoutOf,
  InputPropsOf,
  LayoutPropsOf,
  // Control types
  DefaultValueFn,
  OnChangeFn,
  DeriveProps,
  DeriveHidden,
  ControlSchema,
  ControlDef,
  AnyControlDef,
  InferControlDef,
  // Schema element types
  ControlRef,
  LayoutElement,
  SectionElement,
  SchemaElement,
  ElementInput,
  // Rules
  RuleCondition,
  RuleEffect,
  Rule,
  // Section types
  SectionDef,
  SectionOutput,
  // Form output
  FormOutput,
  // Effects
  SerializedEffect,
  StoredEffect,
  // Element builder
  ElementBuilder,
  // Form schema (output of getSchema)
  FormSchemaControl,
  FormSchema,
} from './types';

// Form builder factory
export { createFormBuilder } from './form-builder';

// Form store and hooks
export {
  createFormStore,
  FormStoreContext,
  useFormStore,
  useFormValue,
  useFormValues,
  useFormActions,
  useFormSchema,
  useFormError,
  useFormErrors,
  useFormStoreApi,
  useFormContext,
  type FormState as FormStoreState,
  type FormStore,
  type FormStoreOptions,
  type CreateFormStoreOptions,
} from './form-store';

// Form builder hook
export { useFormBuilder, type UseFormBuilderOptions, type FormState } from './useFormBuilder';

// Components
export { FormBuilderProvider } from './FormProvider';

// Form Router Hook
export {
  useFormRouter,
  type UseFormRouterOptions,
  type UseFormRouterReturn,
  type FormRouterLike,
  type InferRouterValues,
} from './useFormRouter';
export {
  RenderElements,
  type InputRegistry,
  type LayoutRegistry,
  type PropTransformers,
} from './RenderElements';

// Form Router
export {
  createFormRouter,
  route,
  type FormRouter,
  type FormRoute,
  type FormRouterConfig,
  type ClientConfig,
  type ClientFormRouter,
  type DerivePropsConfig,
  type EffectConfig,
  type InferFormBuilderValues,
} from './form-router';

