import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { Slot } from "radix-ui"

const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-[var(--sp-radius-sm)] border border-transparent bg-clip-padding text-[13px] font-medium whitespace-nowrap transition-[background-color,border-color,color,box-shadow,transform] duration-150 ease-[var(--sp-ease)] outline-none select-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:opacity-48 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        unstyled: "",
        default: "bg-primary text-primary-foreground hover:bg-[var(--brand-hover)] shadow-[var(--shadow-subtle)]",
        outline:
          "border-border bg-card text-foreground hover:border-[var(--line-strong)] hover:bg-muted/70 aria-expanded:bg-muted aria-expanded:text-foreground",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-accent aria-expanded:bg-secondary aria-expanded:text-secondary-foreground",
        ghost:
          "text-[var(--ink-soft)] hover:bg-muted/80 hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground",
        destructive:
          "border-destructive/40 bg-transparent text-destructive hover:bg-[var(--danger-soft)] focus-visible:border-destructive/60 focus-visible:ring-destructive/20",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default:
          "h-[var(--sp-control-md)] gap-1.5 px-3.5 has-data-[icon=inline-end]:pr-2.5 has-data-[icon=inline-start]:pl-2.5",
        xs: "h-7 gap-1 rounded-[var(--sp-radius-xs)] px-2 text-xs in-data-[slot=button-group]:rounded-[var(--sp-radius-sm)] has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-[var(--sp-control-sm)] gap-1.5 rounded-[var(--sp-radius-sm)] px-2.5 text-[13px] in-data-[slot=button-group]:rounded-[var(--sp-radius-sm)] has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-[var(--control-md)] gap-2 px-4 text-sm has-data-[icon=inline-end]:pr-3 has-data-[icon=inline-start]:pl-3",
        icon: "size-[var(--sp-control-md)]",
        "icon-xs":
          "size-7 rounded-[var(--sp-radius-xs)] in-data-[slot=button-group]:rounded-[var(--sp-radius-sm)] [&_svg:not([class*='size-'])]:size-3.5",
        "icon-sm":
          "size-[var(--sp-control-sm)] rounded-[var(--sp-radius-sm)] in-data-[slot=button-group]:rounded-[var(--sp-radius-sm)]",
        "icon-lg": "size-[var(--control-md)]",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={variant === "unstyled" ? className : cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button }
