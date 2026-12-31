# Separate the timeout from the other probe outcomes

On the [Intel queue run](https://github.com/melian-agent/melian/actions/runs/52694949829/job/163080413594), the probe meant to exceed the output limit hit its one-second deadline instead. The one-second case now runs alone. It checks both the timeout message and the failed lens when the attack has no useful evidence. The other four probes have five seconds each to start and show their distinct outcomes. Both tests passed locally. Production limits are unchanged.
