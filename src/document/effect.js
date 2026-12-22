import ItemDialog from "../apps/item-dialog";
import { format, log, systemConfig, localize } from "../util/utility";
import WarhammerScript from "../system/script";
import { WarhammerTestBase } from "../system/test";
import ZoneHelpers from "../util/zone-helpers";
import AreaTemplate from "../util/area-template";

export default class WarhammerActiveEffect extends CONFIG.ActiveEffect.documentClass
{
    // Config object used by systems to hide properties that aren't relevant
    static CONFIGURATION = {
        zones : false,
        exclude : {},
        bracket : ["(", ")"]
    };

    async _preCreate(data, options, user)
    {
        await super._preCreate(data, options, user);

        // Take a copy of the test result that this effect comes from, if any
        // We can't use simply take a reference to the message id and retrieve the test as
        // creating a Test object before actors are ready (scripts can execute before that) throws errors
        let test = game.messages.get(options.message)?.system?.test;

        // Effect regions have a messageId flag, if so, use it as the source test
        if (!test && data.system?.sourceData?.area)
        {
            test = game.messages.get(fromUuidSync(data.system.sourceData.area)?.getFlag(game.system.id, "messageId"))?.system?.test;
        }

        if (test)
        {
            this.updateSource({[`system.sourceData.test`] : {...test}});
        }
        
        if (this.parent)
        {
            if ((await Promise.all(this.parent.runScripts("preUpdateDocument", {data, options, user, type: "effect", document: this }))).some(e => e == false))
            {
                return false;
            }
        }

        let preventCreation = false;
        preventCreation = await this._handleFilter(data, options, user);
        if (preventCreation)
        {
            log(format("WH.EffectFiltered", {name : this.name}), true, this);
            return false;
        }
        preventCreation = await this._handleEffectPrevention(data, options, user);
        if (preventCreation)
        {
            ui.notifications.notify(format("WH.EffectPrevented", {name : this.name}));
            return false; // If avoided is true, return false to stop creation
        }
        preventCreation = await this._handleConditionCreation(data, options, user);
        if (preventCreation)
        {
            return false;
        }
        await this._handleItemApplication(data, options, user);

        return await this.handleImmediateScripts(data, options, user);
    }

    
    async _preUpdate(data, options, user)
    {
        if (this.parent)
        {
            // If expiring, prevent if exempt
            if (data.duration?.expired == true && !this.duration.expired && this.isExpiryExempt)
            {
                return false;
            }

            if ((await Promise.all(this.parent.runScripts("preUpdateDocument", {data, options, user, type: "effect", document: this }))).some(e => e == false))
            {
                return false;
            }
        }
    }


    async _preDelete(options, user)
    {
        if (this.parent)
        {
            if ((await Promise.all(this.parent.runScripts("preUpdateDocument", {options, user, type: "effect", document: this }))).some(e => e == false))
            {
                return false;
            }
        }
    }

    async _onDelete(options, user)
    {
        await super._onDelete(options, user);

        if (this.actor)
        {
            ZoneHelpers.updateFollowedEffects(this.actor.getActiveTokens()[0]?.document);
        }
        
        if (game.user.id != user)
        {
            return;
        }

        if (!options.skipDeletingItems)
        {
            await this.deleteCreatedItems();
        }
        if (this.parent)
        {
            await Promise.all(this.parent.runScripts("updateDocument", {options, user, type: "effect", document: this}));
        }
        for(let script of this.system.scripts.filter(i => i.trigger == "deleteEffect"))
        {
            await script.execute({options, user});
        }

    }

    async _onUpdate(data, options, user)
    {
        await super._onUpdate(data, options, user);
        if (this.actor)
        {
            ZoneHelpers.updateFollowedEffects(this.actor.getActiveTokens()[0]?.document);
        }

        if (game.user.id != user)
        {
            return;
        }

        // If expiring, delete
        // Not using CONFIG.ActiveEffect.expiryAction = "delete" because we need to check isExpiryExempt in preUpdate.
        // if expiryAction is set to delete, no expiry update happens, and there's no indication that the delete came from expiration.
        if (data.duration?.expired == true)
        {
            this.delete({expired: true});
            ui.notifications.info(`${this.name} expired.`);
        }

        // If an owned effect is updated, run parent update scripts
        if (this.parent)
        {
            await Promise.all(this.parent.runScripts("updateDocument", {data, options, user, type: "effect", document: this}));
        }

        if (foundry.utils.hasProperty(data, "system.transferData.area.aura.render") && this.actor && this.actor.getActiveTokens().length)
        {
            ui.notifications.warn("WH.Warning.RenderAuraChange", {permanent: true, localize : true});
        }
    }

    async _onCreate(data, options, user)
    {
        await super._onCreate(data, options, user);
        if (this.actor)
        {
            ZoneHelpers.updateFollowedEffects(this.actor.getActiveTokens()[0]?.document);
        }

        if (game.user.id != user)
        {
            return;
        }

        // If an owned effect is created, run parent update scripts
        if (this.parent)
        {
            await Promise.all(this.parent.runScripts("updateDocument", {data, options, user, type: "effect", document: this}));
        }
        if (this.actor)
        {
            for(let script of this.system.scripts.filter(i => i.trigger == "onCreate"))
            {
                await script.execute({data, options, user});
            }
        }
    }

    // V14 removed the statuses check for this getter, however all transferred effects have their statuses set, so this is still useful.
    // Maybe not ideal but unless every applied effect can define its duration, this seems like the easiest solution
    get isTemporary()
    {
        return super.isTemporary || this.statuses.size > 0;
    }

    // The above isTemporary usage is difficult because Foundry expires temporary effects if they have infinite duration.
    // However, I find infinite temporary effects useful for things that are actually suitable to be temporary, but tracked manually (or not suitable to be tracked by time)
    // i.e. Engaged, Prone, most other conditions
    get isExpiryExempt()
    {
        return this.isTemporary && !Number.isFinite(this.duration.value);
    }

    //#region Creation Handling

    async handleImmediateScripts(data, options, user)
    {

        // Block immediate scripts (when zone effect is placed it shouldn't run immediate scripts)
        if (this.system.transferData.zone.skipImmediateOnPlacement && this.system.transferData.originalType == "zone")
        {
            return;
        }

        let scripts = this.system.scripts.filter(i => i.trigger == "immediate");
        if (scripts.length == 0)
        {
            return true;
        }

        let run = false;
        // Effect is direct parent, it's always applied to an actor, so run scripts
        if (this.parent?.documentName == "Actor")
        {
            run = true;
        }
        // If effect is grandchild, only run scripts if the effect should apply to the actor
        else if (this.parent?.documentName == "Item" && this.parent?.parent?.documentName == "Actor" && this.transfer)
        {
            run = true;
        }
        // If effect is child of Item, and Item is what it's applying to
        else if (this.parent?.documentName == "Item" && this.system.transferData.documentType == "Item")
        {
            run = true;
        }

        if (run)
        {
            if (scripts.length)
            {                                                // args.actor is often used so include it for compatibility 
                let returnValues = await Promise.all(scripts.map(s => s.execute({actor : this.actor, data, options, user})));
                return !this.system.scripts.every(s => s.options?.deleteEffect) && !returnValues.every(v => v == false);
                // If all scripts agree to delete the effect, or all scripts return false, return false (to prevent creation);
            }
        }
    }

    async _handleEffectPrevention()
    {
        if (this.system.transferData.avoidTest.prevention)
        {
            return this.resistEffect();
        }
    }
    
    /** 
     * This function handles creation of new conditions on an actor
     * If an Item adds a Condition, prevent that condition from being added, and instead call `addCondition` 
     * This prevents the Condition from being removed when the item is removed, but more importantly
     * `addCondition` handles Minor conditions turning into Major if a second Minor is added.
     * @param {object} data effect creation data
     * @param {object} options effect creation options
     * @returns {boolean} Whether to prevent normal creation workflow
     */
    async _handleConditionCreation(data, options)
    {
        // options.condition tells us that it has already gone through addCondition, so this avoids a loop
        if (this.isCondition && !options.condition && !options.temporary) 
        {
            // If adding a condition, prevent it and go through `addCondition`      // TODO handle these options
            await this.parent?.addCondition(this.key, this.conditionValue, {origin: this.origin, flags : this.flags});
            return true;
        }
    }

    /**
     * There is a need to support applying effects TO items, but I don't like the idea of actually
     * adding the document to the item, as it would not work with duration handling modules and 
     * would need a workaround to show the icon on a Token. Instead, when an Item type Active Effect
     * is applied, keep it on the actor, but keep a reference to the item(s) being modified (if none, modify all)
     * 
     */
    async _handleItemApplication()
    {
        let transferData = this.system.transferData;
        if (transferData.documentType == "Item" && this.parent?.documentName == "Actor" && this.system.itemTargetData.ids.length == 0) // Could already be configured before effect is applied
        {
            let items = this.parent.items.contents;
            let filter = this.system.filterScript;

            if (!filter && !transferData.prompt)
            {
                this.updateSource({"system.itemTargetData.allItems" : true});
                return;
            }

            // If this effect specifies a filter, narrow down the items according to it
            // TODO this filter only happens on creation, so it won't apply to items added later
            if (filter)
            {
                items = items.filter(i => filter.execute(i)); // Ids of items being affected. If empty, affect all
            }

            // If this effect specifies a prompt, create an item dialog prompt to select the items
            if (transferData.prompt)
            {
                items = await ItemDialog.create(items, "unlimited", {text: "Select Item", title: this.name});
            }


            if (!items.length)
            {
                ui.notifications.error("WH.Error.AppliedEffectNoItems", {localize: true});
                throw "Failed to apply Effect";
            }

            this.updateSource({"system.itemTargetData.ids" : items.map(i => i.id)});
        }
    }

    async _handleFilter()
    {
        let transferData = this.system.transferData;
        let filter = this.system.filterScript;
        if (!filter)
        {
            return;
        }

        if (transferData.documentType == "Item" && this.parent?.documentName == "Actor")
        {
            return; // See above, _handleItemApplication
        }


        if (this.parent)
        {
            return filter.execute(this.parent);
        }
    }


    async resistEffect()
    {
        let actor = this.actor;

        // If no owning actor, no test can be done
        if (!actor || this.parent.documentName == "Item")
        {
            return false;
        }

        let transferData = this.system.transferData;

        // If no test, cannot be avoided
        if (transferData.avoidTest.value == "none")
        {
            return false;
        }

        if (transferData.avoidTest.value == "script")
        {
            let script = new WarhammerScript({label : `${localize("WH.Resist")}: ${this.effect}`, script : transferData.avoidTest.script, async: true}, WarhammerScript.createContext(this));
            return await script.execute();
        }
    }

    async runPreApplyScript(args)
    {
        if (!this.system.transferData.preApplyScript)
        {
            return true; // If no preApplyScript, do not prevent applying
        }
        else 
        {
            let script = new WarhammerScript({script : this.system.transferData.preApplyScript, label : format("WH.PreApplyScript", {name: this.name}), async: true}, WarhammerScript.createContext(this));
            return await script.execute(args);
        }
    }

    /**
     * Delete all items created by scripts in this effect
     * @returns {Array<WarhammerItem>} List of deleted items
     */
    deleteCreatedItems()
    {
        if (this.actor)
        {
            let createdItems = this.getCreatedItems();
            if (createdItems.length)
            {
                ui.notifications.notify(format("WH.DeletingEffectItems", {items : createdItems.map(i => i.name).join(", ")}));
                return this.actor.deleteEmbeddedDocuments("Item", createdItems.map(i => i.id));
            }
        }
        return [];
    }

    getCreatedItems()
    {
        return this.actor.items.filter(i => i.getFlag(game.system.id, "fromEffect") == this.id);
    }

    //#endregion

    prepareData() 
    {
        super.prepareData();

        if (this.system.transferData.enableConditionScript && this.actor)
        {
            this.conditionScript = new WarhammerScript({script : this.system.transferData.enableConditionScript, label : format("WH.EnableScript", {name: this.name})}, WarhammerScript.createContext(this));
            this.disabled = !this.conditionScript.execute();
        }

        // Refresh scripts
        this._scripts = undefined;

        if (this.parent?.documentName == "Item")
        {
            this.transfer = this.determineTransfer();
        }
    }

    determineTransfer()
    {
        let application = this.system.transferData;

        let allowed = (application.type == "document" && application.documentType == "Actor");

        if (this.parent.documentName == "Item")
        {
            allowed = allowed && this.item.system.shouldTransferEffect(this);
        }
        
        return allowed;
    }


    convertToPassive()
    {
        return {
            duration: null,
            statuses : []
        };
    }

    // To be applied, some data needs to be changed
    // Convert type to document, as applying should always affect the document being applied
    // Set the origin as the actor's uuid
    // convert name to status so it shows up on the token
    convertToApplied()
    {
        let effect = this.toObject();

        effect.system.transferData.originalType = effect.system.transferData.type;

        // "other" is generally assumed to be target, but assume aura if transferred aura is checked
        if (effect.system.transferData.type == "other" && effect.system.transferData.area.aura.transferred)
        {
            effect.system.transferData.type = "aura";
        }

        // An applied transferred aura should stay as an aura type, but it is no longer transferred
        if (effect.system.transferData.type == "aura" && effect.system.transferData.area.aura.transferred)
        {
            effect.system.transferData.area.aura.transferred = false;
        }

        // An applied transferred follow zone effect should stay as a zone type, but it is no longer transferred
        else if (effect.system.transferData.type == "zone" && effect.system.transferData.zone.type == "follow")
        {
            effect.system.transferData.zone.following = this.actor.getActiveTokens()[0]?.document?.uuid;
            effect.system.sourceData.actor = this.actor.uuid;
            effect.system.transferData.zone.transferred = false;
        }

        else 
        {
            if (effect.system.transferData.type == "damage" && effect.system.transferData.documentType == "Item")
            {
                effect.system.transferData.documentType = "Actor"; // There is never really a case when an item goes through normal damage application. 
            }
            
            effect.system.transferData.type = "document";

        }

        if (this.item)
        {
            effect.system.sourceData.item = this.item.uuid;
        }

        // When transferred to another actor, effects lose their reference to the item it was in
        // So if a effect pulls its avoid test from the item data, it can't, so place it manually
        if (this.system.transferData.avoidTest.value == "item")
        {
            effect.system.transferData.avoidTest.value = "custom";
            foundry.utils.mergeObject(effect.system.transferData.avoidTest, this.item?.system.getAvoidTestData() || {});
        }
    
        effect.origin = this.actor?.uuid || effect.origin;
        effect.statuses = effect.statuses.length ? effect.statuses : [effect.name.slugify()];

        return effect;
    }

    async handleCanvasDrop({x, y, elevation=0})
    {
        const token = Array.from(canvas.tokens.quadtree.getObjects(new PIXI.Rectangle(x, y, 0, 0)))
            .sort((a, b) => a._lastSortedIndex - b._lastSortedIndex).at(0);

        // Effect may have been dropped on an Actor
        let dropActor = token?.actor;


        // Not-followed zone effect, apply to zone dropped onto, if none, prompt zone
        if (this.system.transferData.type == "zone" && this.system.transferData.zone.type != "follow")
        {
            let regions = canvas.scene.regions.filter(r => r.testPoint({x, y, elevation}));
            this.applyToZone(regions.map(i => i.id));
        }

        // Create area effect preview if area effect
        if (this.system.transferData.type == "area")
        {
            let template = await AreaTemplate.fromEffect({effect: this});
            template.drawPreview();
            template.moveTo({x, y});
        }

        // Just apply to dropped actor if not area/zone/aura effect
        if (this.system.transferData.type == "document" || 
        this.system.transferData.type == "target" || 
        this.system.transferData.type == "damage")
        {
            if (!dropActor)
            {
                ui.notifications.error("WH.Error.NoTargetDrop", {localize: true});
            }
            else 
            {
                dropActor.applyEffect({effects: this});
            }
        }

        // Create aura/followed zone directly ("applying" would remove the aura)
        if (this.system.transferData.type == "aura" ||
        (this.system.transferData.type == "zone" && this.system.transferData.zone.type == "follow"))
        {
            if (!dropActor)
            {
                ui.notifications.error("WH.Error.NoTargetDrop", {localize: true});
            }
            else 
            {
                dropActor.createEmbeddedDocuments("ActiveEffect", [this]);
            }
        }
    }

    // helper function for scripts to check zone actors
    // If no zone  is provided, just use the actor's zones
    actorsInZone(regions)
    {
        if (!regions)
        {
            regions = Array.from(this.actor?.getActiveTokens()[0]?.document.regions || []);
        }
        if (!(regions instanceof Array))
        {
            regions = [];
        }

        let actors = new Set();

        for(let region of regions)
        {
            let tokens = Array.from(region.tokens);
            for(let t of tokens)
            {
                if (t.actor)
                {
                    actors.add(t.actor);
                }
            }
        }

        return Array.from(actors).filter(a => a.uuid != this.actor?.uuid);
    }

    performEffectApplication()
    {

        if (this.system.transferData.type == "target" || (this.system.transferData.type == "aura" && this.system.transferData.area.aura.transferred))
        {
            return this.applyToTargets();
        }
        if (this.system.transferData.type == "area")
        {
            return this.applyToArea();
        }
        if (this.system.transferData.type == "zone")
        {
            return this.applyToZone();
        }
    }

    /**
     * Override to remove return when no statuses or changes
     * @override
     */
    _displayScrollingStatus(enabled) 
    {
        const actor = this.target;
        const tokens = actor.getActiveTokens(true);
        const text = `${enabled ? "+" : "−"}(${this.name})`;
        for ( const token of tokens ) 
        {
            if ( !token.visible || token.document.isSecret ) {continue;}
            canvas.interface.createScrollingText(token.center, text, {
                anchor: CONST.TEXT_ANCHOR_POINTS.CENTER,
                direction: enabled ? CONST.TEXT_ANCHOR_POINTS.TOP : CONST.TEXT_ANCHOR_POINTS.BOTTOM,
                distance: (2 * token.h),
                fontSize: 28,
                stroke: 0x000000,
                strokeThickness: 4,
                jitter: 0.25
            });
        }
    }

    async applyToTargets() 
    {
        let effectData;
        effectData = this.convertToApplied();
    
        let targets = Array.from(game.user.targets).map(t => t.actor);    
        if (effectData.system.transferData.selfOnly)
        {
            targets = [this.actor];
        }
        if (!(await this.runPreApplyScript({targets, effectData})))
        {
            return;
        }
        game.canvas.tokens.setTargets([]);
    
        await Promise.all(
            targets.map(target => target.applyEffect({effectData}))
        );
    }
    
    async applyToArea() 
    {
        let effectData;
        effectData = this.convertToApplied();

        if (!(await this.runPreApplyScript({effectData})))
        {
            return;
        }
        let template = await AreaTemplate.fromEffect({effectUuid: this.uuid}, null, null, foundry.utils.diffObject(effectData, this.convertToApplied()));
        await template.drawPreview();
    }

    async applyToZone(zoneIds=[]) 
    {
        let effectData;
        effectData = this.convertToApplied();

        if (!(await this.runPreApplyScript({effectData})))
        {
            return;
        }
        ZoneHelpers.promptZoneEffect({effectData : [effectData], zoneIds});
    };

    get show()
    {
        return true;
    }

    get scripts()
    {
        return this.system.scripts;
    }

    get item()
    {
        if (this.parent?.documentName == "Item")
        {
            return this.parent;
        }
        else
        {
            return undefined;
        }
    }

    get actor()
    {
        if (this.parent?.documentName == "Item")
        {
            return this.parent.parent;
        }
        else if (this.parent?.documentName == "Actor")
        {
            return this.parent;
        }
        else 
        {
            return undefined;
        }
    }

    get source()
    {
        if (this.parent?.documentName == "Item")
        {
            return this.parent.name;
        }
        else
        {
            return super.sourceName;
        }
    }

    
    get originDocument() 
    {
        return fromUuidSync(this.origin);
    }

    get radius()
    {
        if (typeof this.system.transferData.area.radius === 'number') 
        {
            return this.system.transferData.area.radius;
        }
        try 
        {
            return Roll.safeEval(Roll.getFormula(Roll.parse(this.system.transferData.area.radius, {effect : this, actor : this.actor, item : this.item})));
        }
        catch(e) 
        {
            console.log("Could not resolve radius: " + e);
            return null;
        }
    }

    get key () 
    {
        return Array.from(this.statuses)[0] || this.getFlag("core", "statusId");
    }

    get conditionId()
    {
        return this.key;
    }

    get specifier() 
    {
        return (/^(?<base>.+?)[[|(<](?<specifier>.*?)[\]|)>]$/gm).exec(this.name)?.groups.specifier.trim();
    }

    setSpecifier(specifier)
    {
        if (this.specifier)
        {
            return this.name.replace(this.specifier, specifier);
        }
        else 
        {
            return `${this.name} ${this.constructor.CONFIGURATION.bracket[0]}${specifier}${this.constructor.CONFIGURATION.bracket[1]}`;
        }
    }

    get baseName() 
    {
        return (/^(?<base>.+?)[[|(<](?<specifier>.*?)[\]|)>]$/gm).exec(this.name)?.groups.base.trim() || this.name;
    }

    setBase(base)
    {
        if (this.specifier)
        {
            return `${base} (${this.specifier})`;
        }
        else 
        {
            return base;
        }   
    }

    get isCondition() 
    {
        return !!systemConfig().conditions[this.key];
    }

    get testDisplay() 
    {
        return "";
    }

    /**
     * Some effects are created in memory, not in the database.
     * Most notably item traits/properties
     * @returns {string|undefined} The path flag value for this effect, if set.
     */
    get path()
    {
        return this.getFlag(game.system.id, "path");
    }

    get manualScripts()
    {
        let scripts = this.scripts.filter(i => i.trigger == "manual").map((script, index) => 
        {
            script.index = index; // When triggering manual scripts, need to know the index (listing all manual scripts on an actor is messy)
            return script;
        });

        if (this.disabled)
        {
            scripts = scripts.filter(i => i.options.runIfDisabled);
        }

        scripts = scripts.filter(i => 
        {
            return !i.hidden({});
        });

        return scripts;
    }

    get sheetButtons() 
    {
        let manualScripts = this.manualScripts;
        return manualScripts.map(s => 
        {
            return {
                label : s.Label,
                type : "manualScript",
                class : "trigger-script",
                uuid : s.effect.uuid,
                path : s.effect.getFlag(game.system.id, "path"),
                index : s.index
            };
        });
    }

    get sourceTest() 
    {
        let test = this.system.sourceData.test;
        return test;
        // if (test instanceof WarhammerTestBase)
        // {
        //     return test;
        // }
        // else 
        // {
        //     return test.data;
        // }
    }

    get sourceActor() 
    {
        if (this.system.sourceData.actor && fromUuidSync(this.system.sourceData.actor))
        {
            return fromUuidSync(this.system.sourceData.actor);
        }
        if (this.sourceTest && !foundry.utils.isEmpty(this.sourceTest))
        {
            return CONFIG.ChatMessage.documentClass.getSpeakerActor(this.sourceTest.context.speaker);   
        }
        else if (this.sourceItem)
        {
            return this.sourceItem?.actor;
        }
        else if (this.sourceArea)
        {
            return this.sourceArea.attachment.token?.actor;
        }
        else 
        {
            return null;
        }
    }

    get sourceItem() 
    {
        return fromUuidSync(this.system.sourceData.item);
    }

    get sourceZone()
    {
        return fromUuidSync(this.system.sourceData.zone);
    }

    get sourceArea()
    {
        return fromUuidSync(this.system.sourceData.area);
    }

    get auraRegion()
    {
        if (this.isAura)
        {
            return canvas.scene?.regions.find(r => r.getFlag(game.system.id, "effectUuid") == this.uuid);
        }
        return null;
    }

    // Check if is an active aura (not a transferred aura).
    get isAura()
    {
        return this.system.transferData.type == "aura" && !this.system.transferData.area.aura.transferred;
    }

    get changeKeys()
    {
        return {choices: [], groups: []};
    }

    static getCreateData(effectData, overlay=false)
    {
        const createData = foundry.utils.deepClone(effectData);
        if ( overlay ) 
        {
            createData.flags = {core : {overlay : true}};
        }
        if (!createData.duration)
        {
            createData.duration = {};
        }
        delete createData.id;
        return createData;
    }

    /**
     * 
     * @inheritdoc
     * @param {object} config Configuration for embedding behavior, changes for each system/type
     */
    async toEmbed(config, options={})
    {

        let el = document.createElement("div");
        if (config.includeName)
        {
            el.innerHTML = await TextEditor.enrichHTML(this.description.replace("<p>", `<p>@UUID[${this.uuid}]{${config.label || this.name}}: `), {relativeTo: this});
        }
        else 
        {
            el.innerHTML = await TextEditor.enrichHTML(this.description, {relativeTo: this});
        }

        return el;
    }
}