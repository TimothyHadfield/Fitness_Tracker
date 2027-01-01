# Strength figure, second version (plan, 2027-01-01)

Page: https://timothyhadfield.github.io/Fitness_Tracker/strength-figure/ (linked from nowhere, made-up numbers).

## Tim's words, 2027-01-01
1. "for the strength figures, I like the design, but I think the muscles are far too exaggerated and everything. I think we should try to stay realistic with it and make the max big, but not ridiculous. Also for the girl, make the limit a lot lower and the default a lot lighter. Maybe also make a with-skin design so that they know what it looks like maybe in real life. Just make the lower end quite lower and the upper end realistic. Also eventually we could even make a fat slider for the user to choose or maybe the cite automatically fit based on weight or last workout or something."
2. "also could you do a lot of work to make sure all the muscles and everything are anatomically correct and everything. I don't want to make it fake in any capacity."
3. "also make sure the lines between muscle groups are clean and maybe even do research into if there's reasonable separation inside muscle groups and we can choose to highlight those sections if we want. Just do a lot of research and try to make the 3D visual look really clean and everything with the details and coloring and whatnot."

Later, not now: the fat slider, or fitting the figure to weight or the last workout.

## Sources
- Muscle borders: BodyParts3D 4.0 (CC BY 4.0), muscles scanned from a real man. It has the real sections: chest 3, deltoid 3, quads 4, trapezius 3, biceps 2, triceps 3. It has no latissimus and no separate rectus abdominis.
- Body sizes: ANSUR II, the US Army survey (4,082 men, 1,986 women), for the low end and the middle. Trained bodies: the studies in the research notes.
- Skin look: MakeHuman base mesh (CC0).

## Faults measured in version 1
- Quads colour covers sartorius and adductors and is cut off at the top.
- Shoulder colour runs into biceps and triceps.
- The woman's breast is coloured as chest muscle.
- The smallest body is already very muscular.

## Build
1. Muscle areas: seeds checked against the scan, borders snapped to the grooves of the figure, per section, both sexes.
2. Borders drawn per pixel from a mask picture, so they are even and sharp when zoomed.
3. Girths (arm, thigh, chest, shoulder, calf, waist) set to measured values for the low end, the default and the maximum.
4. Skin look beside the muscle look. Plain clothing.
5. Test: areas against the scan, girths against the numbers, then 393 px and laptop.
