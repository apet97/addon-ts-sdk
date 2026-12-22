# Let a person type the address of a service

The page has a `secret` field, because an address such as a chat webhook holds a token:

{{handler outside components.panel}}

Now the page has a form of its own for `connect`, so the generator draws no button for that action. Run `npm run regenerate` after you wrote the form.

The action checks the address, tries it and saves it:

{{handler outside components.panel.actions.connect}}

For a service with `url` or `variable`, `ctx.outside.<id>` has:

{{fields OutsideService}}

For a service with `typedBy`:

{{fields TypedOutsideService}}
