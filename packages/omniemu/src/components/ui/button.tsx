import type { ButtonHTMLAttributes, Ref } from "react";
import { cn } from "../../utils";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  ref?: Ref<HTMLButtonElement>;
  variant?: "primary" | "line" | "ghost" | "danger";
  icon?: boolean;
};

export function Button({
  variant = "line",
  icon = false,
  className,
  type = "button",
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cn("btn", `btn-${variant}`, icon && "btn-icon", className)}
      {...props}
    />
  );
}
