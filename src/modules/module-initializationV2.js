import { format, systemConfig } from "../util/utility";
import { WarhammerModuleContentHandler } from "./content-handler";
import { localize } from "../util/utility";

const { ApplicationV2 } = foundry.applications.api;
const { HandlebarsApplicationMixin } = foundry.applications.api;

export class WarhammerModuleInitializationV2 extends HandlebarsApplicationMixin(ApplicationV2)
{

    static DEFAULT_OPTIONS = {
        window : {
            title : "WH.Initializer.Title",
            resizable: true
        },
        position : {
            width: 1000,
            height: 800
        },
        actions : {
            initialize : this.initialize,
            initializeAll : this.initializeAll,
            update : this.update,
            delete : this.delete
        },
        classes : ["warhammer", "module-initializer"],
        id : "module-initializer"
    };

    static PARTS = {
        initializer : {
            template: "modules/warhammer-lib/templates/modules/module-initialization.hbs"
        }
    };

    async _prepareContext(options)
    {
        let context = await super._prepareContext(options);
        context.modules = Object.keys(systemConfig().premiumModules).filter(i => i != game.system.id).map(m => 
        {
            let module = game.modules.get(m)?.toJSON();
            let moduleData = {
                installed : !!module,
                active : game.modules.get(m)?.active,
                initialized : game.modules.get(m)?.active && game.settings.get(m, "initialized"),
                data : module,
                title : systemConfig().premiumModules[m],
                key: m
            };            
            if (!moduleData.installed)
            {
                moduleData.tooltip = "WH.Initializer.Tooltips.NotInstalled";
            }
            else if (!moduleData.active)
            {
                moduleData.tooltip = "WH.Initializer.Tooltips.NotActive";
            }
            return moduleData;
        });
        context.canInitializeAll = this.uninitializedModules.length > 0;
        return context;
    }

    get uninitializedModules()
    {
        return Object.keys(systemConfig().premiumModules)
            .filter(i => i != game.system.id)
            .map(i => game.modules.get(i))
            .filter(m => m?.active && m.flags.initializationPacks?.length && !game.settings.get(m.id, "initialized"));
    }

    packSummary(module)
    {
        let packs = module.flags.initializationPacks.map(p => game.packs.get(p));
        return `<ul>${packs.map(p => `<li>${p.metadata.type}: ${p.index.size}</li>`).join("")}</ul>`;
    }

    /**
     * Import a module's content, mark it as initialized, and notify the user of the outcome
     * @param {Module} module Module to initialize
     * @returns {Promise<boolean>} Whether the module was initialized, false if the user declined or it failed
     */
    async initializeModule(module)
    {
        try 
        {
            if (!(await new WarhammerModuleContentHandler(module).initialize()))
            {
                return false;
            }
            await game.settings.set(module.id, "initialized", true);
            ui.notifications.success(`${module.title}: ${localize("WH.Initialization.Complete")}`);
            return true;
        }
        catch(e)
        {
            console.error(e);
            ui.notifications.error(format("WH.Initialization.Failed", {title : module.title}));
            return false;
        }
    }

    static async initialize(ev, target)
    {
        let key = target.closest("[data-module]").dataset.module;
        let module = game.modules.get(key);
        let dialogContent = format("WH.Initializer.DialogContent", {title : module.title, description : module.description});
        dialogContent += `
        ${this.packSummary(module)}
        <hr>
        ${systemConfig().copyrightText.replace("@AUTHORS@", Array.from(module.authors).slice(0, module.authors.size - 1).map(i => i.name).join(", "))}
        `;
        if (await foundry.applications.api.DialogV2.confirm({window: {title : `${localize("WH.Initialize")} ${module.title}`}, content : dialogContent, classes : ["initialization"], position : {width : 800}}))
        {
            await this.initializeModule(module);
            if (this.rendered)
            {
                this.render();
            }
        }
    }

    static async initializeAll(ev, target)
    {
        let modules = this.uninitializedModules;
        let authors = new Set(modules.flatMap(m => Array.from(m.authors).slice(0, m.authors.size - 1).map(i => i.name)));
        let content = `
        ${localize("WH.Initializer.InitializeAllContent")}
        <ul>
        ${modules.map(m => `<li><strong>${m.title}</strong>${this.packSummary(m)}</li>`).join("")}
        </ul>
        <hr>
        ${systemConfig().copyrightText.replace("@AUTHORS@", Array.from(authors).join(", "))}
        `;
        if (!(await foundry.applications.api.DialogV2.confirm({window: {title : "WH.Initializer.InitializeAll"}, content, classes : ["initialization"], position : {width : 800}})))
        {
            return;
        }

        target.disabled = true;
        let initialized = 0;
        // Must be sequential, as modules can share documents and prompt to resolve duplicates
        for (let module of modules)
        {
            if (await this.initializeModule(module))
            {
                initialized++;
            }
        }

        if (initialized)
        {
            // Permanent, as this can take long enough that the user has stopped watching
            ui.notifications.success(format("WH.Initializer.InitializeAllComplete", {initialized, total : modules.length}), {permanent : true});
        }

        if (this.rendered)
        {
            this.render();
        }
    }

    static async update(ev, target)
    {
        let key = target.closest("[data-module]").dataset.module;
        let module = game.modules.get(key);
        
        let update = await foundry.applications.api.DialogV2.wait({
            window: { title: game.i18n.format("WH.Initializer.UpdaterTitle", {module : module.title})},
            content: `
                ${localize("WH.Initializer.UpdaterText")}
              <label><input type="checkbox" name="actors"> ${localize("WH.Initializer.OverwriteActors")}</label>
              <label><input type="checkbox" name="journals"> ${localize("WH.Initializer.OverwriteJournals")}</label>
              <label><input type="checkbox" name="tables"> ${localize("WH.Initializer.OverwriteTables")}</label>
              <label><input type="checkbox" name="scenes"> ${localize("WH.Initializer.OverwriteScenes")}</label>
              <label><input type="checkbox" name="macros"> ${localize("WH.Initializer.OverwriteMacros")}</label>
              <hr>
              <label><input type="checkbox" name="excludeNameChanges"> ${localize("WH.Initializer.UpdaterExclude")}</label>
              <p class="hint">${localize("WH.Initializer.UpdaterExcludeHint")}</p>
            `,
            classes : ["initialization"],
            buttons : [{
                action: "update",
                label: "Update",
                callback: (event, button, dialog) => new foundry.applications.ux.FormDataExtended(button.form).object
            },
            {
                action: "cancel",
                label: "Cancel",
                callback: (event, button, dialog) => false

            }]
        });

        if (update)
        {
            new WarhammerModuleContentHandler(module).update(update);
        }
    }

    static async delete(ev, target)
    {
        let key = target.closest("[data-module]").dataset.module;
        let module = game.modules.get(key);
        if (await foundry.applications.api.DialogV2.confirm({window: {title : format("WH.Initializer.DeleteModuleContent", {module : module.title})}, 
            content : format("WH.Initializer.DeleteModuleContentDesc", {module : module.title}),
            classes : ["initialization"]
        }))
        {
            await new WarhammerModuleContentHandler(module).delete();
            await game.settings.set(key, "initialized", false);
            if (this.rendered)
            {
                this.render();
            }
        }
    }
}