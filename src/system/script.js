import ItemDialog from "../apps/item-dialog";
import { log, systemConfig } from "../util/utility";
const {mergeObject} = foundry.utils;

export default class WarhammerScript
{
    constructor(data, context={})
    {
        this.script = data.script;
        this.label = data.label;
        this.trigger = systemConfig().triggerMapping[data.trigger] || data.trigger;
        this.options = data.options || {};
        this.async = this.trigger ? !systemConfig().syncTriggers.includes(this.trigger) : (data.async || false);
        this.context = context;
        this.context.script = this;
    }

    _handleScriptId(string)
    {
        let script;
        let regex = /\[Script.([a-zA-Z0-9]{16})\]/gm;
        let id = Array.from(string.matchAll(regex))[0]?.[1];
        if (id)
        {
            script = systemConfig().effectScripts[id];
            if (!script)
            {
                console.warn(`Script ID ${id} not found`, this);
            }
        }
        return script || string;
    }

    execute(args)
    {
        try 
        {
            let debug = CONFIG.debug.scripts == true || CONFIG.debug.scripts == this.trigger;
            let script = this._handleScriptId(this.script);
            let scriptFunction = this.async ? Object.getPrototypeOf(async function () { }).constructor : Function;
            log("Running Script > " + this.Label);
            return (new scriptFunction("args",`${debug ? "debugger;" : ""}` + script)).bind(this.context)(args);
        }
        catch(e)
        {
            console.error(`Script ${this.Label} threw error: ${e}.\n${this.item ? `Item: ${this.item.name}\n` : ""} Context and Arguments:`, this.context, args);
        }
    }


    // Dialog modifiers / manual only
    hidden(args)
    {
        if (!this.options?.hideScript)
        {
            return false; // Default to not hidden if no script
        }
        else 
        {
            try 
            {
                return this._runSubscript(args, this.options?.hideScript, "Hide");
            }
            catch(e)
            {
                return false; // Default to not hidden if error
            }
        }
    }

    // Dialog modifiers only
    activated(args)
    {
        if (!this.options?.activateScript)
        {
            return false; // Default to not activated if no script
        }
        else 
        {
            try 
            {
                return this._runSubscript(args, this.options?.activateScript, "Activate");
            }
            catch(e)
            {
                return false; // Default to not activated if error
            }
        }
    }

    // Dialog modifiers only
    submission(args)
    {
        if (this.options?.submissionScript)
        {
            return this._runSubscript(args, this.options?.submissionScript, "Submission", true);
        }
    }

    _runSubscript(args, script, name, async=false)
    {
        try 
        {
            let debug = CONFIG.debug.scripts == true || CONFIG.debug.scripts == this.trigger;
            script = this._handleScriptId(script);
            log("Running Script > " + this.Label);
            let scriptFunction = async ? Object.getPrototypeOf(async function () { }).constructor : Function;
            return new scriptFunction("args",`${debug ? "debugger;" : ""}` + script).bind(this.context)(args);
        }
        catch(e)
        {
            console.error(`${name} Subscript ${this.Label} threw error: ${e}.\n Context and Arguments:`, this.context, args);
            throw e;
        }
    }

    //#region Helpers

    notification(content, type="info", permanent=false)
    {
        ui.notifications.notify(`<strong>${this.context.effect.name}</strong>: ${content}`, type, {permanent});
    }

    error(content, permanent)
    {
        return this.notification(content, "error", permanent);
    }

    warn(content, permanent)
    {
        return this.notification(content, "warning", permanent);
    }

    message(content, chatData={})
    {
        return CONFIG.ChatMessage.documentClass.create(foundry.utils.mergeObject({content}, this.getChatData(chatData)));
    }
    
    dialogConfig(content, config={})
    {
        return foundry.utils.mergeObject({window: {title: this.effect.name}, content}, config);
    }

    dialog(content, type="confirm", config={})
    {
        return foundry.applications.api.Dialog[type](this.dialogConfig(content, config));
    }

    async roll(formula, messageData={})
    {
        let roll = await new Roll(formula).roll();
        if (messageData != false)
        {
            roll.toMessage(this.getChatData(messageData));
        }
        return roll.total;
    }


    async chooseEffect({filter, item=this.item, number=1, title, text}={})
    {
        if (item)
        {
            let effects = item.effects.contents.filter(i => i.id != this.effect.id);

            if (filter)
            {
                effects = effects.filter(filter);
            }

            let choice = await ItemDialog.create(effects, number, {title : title ?? this.effect.name, text : text ?? this.label});
            if (choice)
            {
                return choice[0];
            }
        }
    }

    scriptNotification(...args)
    {
        return this.notification(...args);
    }

    scriptMessage(...args)
    {
        return this.message(...args);
    }

    getChatData(merge={})
    {
        return mergeObject({
            speaker : {alias : this.context.actor?.name || this.context?.item.name},
            flavor : this.context.effect.name || this.context.item.name || ""
        }, merge);
    }
    //#endregion

    get actor() 
    {
        return this.context.actor;
    }
    
    get item() 
    {
        return this.context.item;
    }

    get effect()
    {
        return this.context.effect;
    }

    get Label() 
    {
        return Roll.replaceFormulaData(this.label, this);
    }

    static createContext(document)
    {
        let context = {};
        if (document.documentName == "ActiveEffect")
        {
            context.actor = document.actor;
            context.item = document.item;
            context.effect = document;
        }

        if (document.documentName == "Item")
        {
            context.actor = document.actor;
            context.item = document;
        }
        
        if (document.documentName == "Actor")
        {
            context.actor = document;
        }

        return context;
    }
}