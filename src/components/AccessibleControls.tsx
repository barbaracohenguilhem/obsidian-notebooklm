import * as React from 'react';

export interface IconButtonProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> {
  /** Required accessible name announced to assistive technologies. */
  label: string;
  title?: string;
  'aria-expanded'?: React.AriaAttributes['aria-expanded'];
  'aria-controls'?: React.AriaAttributes['aria-controls'];
  'aria-pressed'?: React.AriaAttributes['aria-pressed'];
  children: React.ReactNode;
}

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(
  (
    {
      label,
      title,
      type = 'button',
      'aria-expanded': ariaExpanded,
      'aria-controls': ariaControls,
      'aria-pressed': ariaPressed,
      children,
      ...rest
    },
    ref
  ) => {
    const decoratedChildren = React.Children.map(children, (child) => {
      if (React.isValidElement(child)) {
        return React.cloneElement(
          child as React.ReactElement<Record<string, unknown>>,
          { 'aria-hidden': true }
        );
      }
      return child;
    });

    return (
      <button
        ref={ref}
        type={type}
        aria-label={label}
        title={title}
        aria-expanded={ariaExpanded}
        aria-controls={ariaControls}
        aria-pressed={ariaPressed}
        {...rest}
      >
        {decoratedChildren}
      </button>
    );
  }
);

IconButton.displayName = 'IconButton';

export interface VisuallyHiddenProps extends React.HTMLAttributes<HTMLElement> {
  as?: 'span' | 'label' | 'div';
  htmlFor?: string;
  children: React.ReactNode;
}

export const VisuallyHidden: React.FC<VisuallyHiddenProps> = ({
  as = 'span',
  className,
  htmlFor,
  children,
  ...rest
}) => {
  const combinedClassName = className
    ? `notebooklm-sr-only ${className}`
    : 'notebooklm-sr-only';

  if (as === 'label') {
    return (
      <label className={combinedClassName} htmlFor={htmlFor} {...rest}>
        {children}
      </label>
    );
  }

  if (as === 'div') {
    return (
      <div className={combinedClassName} {...rest}>
        {children}
      </div>
    );
  }

  return (
    <span className={combinedClassName} {...rest}>
      {children}
    </span>
  );
};
