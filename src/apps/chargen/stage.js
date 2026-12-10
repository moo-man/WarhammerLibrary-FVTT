const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
import DraggableApp from "../draggable";
import { format } from "../../util/utility";

export class BaseCharacterCreationStage extends DraggableApp(HandlebarsApplicationMixin(ApplicationV2))
{

    static DEFAULT_OPTIONS = 
        {
            tag: "form",
            classes : ["warhammer", "character-creation-stage"],
            window : {
                title : "WH.CharacterCreation.Stage",
                contentClasses : ["standard-form"]
            },
            position : {

            },
            actions : {
            },
            form: {
                handler: this.submit,
                submitOnChange: false,
                closeOnSubmit: true
            },
            dragDrop: []
        };

    static PARTS = {
        stage : { template : "" },
        footer : {
            template : "templates/generic/form-footer.hbs"
        }
    };

    constructor(actor, args, context, options)  
    {
        super(options);
        this.actor = actor;
        this.context = context;
        this.data = context.data || {};
        this.handleStageArgs(args);
        // Resumed from a previous session: put back what was filled in
        if (context.savedData)
        {
            this.restoreData(context.savedData);
            delete context.savedData;
        }
    }

    /**
     * Data to save so the stage can be filled out again when character creation is resumed.
     * Top level values holding Documents or Promises are left out: handleStageArgs rebuilds them.
     * @returns {object}
     */
    serializeData()
    {
        let saved = {};
        for (let [key, value] of Object.entries(this.data))
        {
            if (this.constructor._isSerializable(value))
            {
                saved[key] = value;
            }
        }
        return foundry.utils.deepClone(saved);
    }

    /**
     * @param {object} saved Data from serializeData
     */
    restoreData(saved)
    {
        Object.assign(this.data, foundry.utils.deepClone(saved));
    }

    static _isSerializable(value, depth = 0)
    {
        if (value instanceof Promise || value instanceof foundry.abstract.DataModel || typeof value == "function")
        {
            return false;
        }
        if (depth > 8 || value === null || typeof value != "object")
        {
            return true;
        }
        return Object.values(value).every(v => this._isSerializable(v, depth + 1));
    }
    
    static start(actor, species, context, options)
    {
        return new this(actor, species, context, options);
    }

    async _prepareContext(options)
    {
        let context = await super._prepareContext(options);
        context.rootId = this.id;
        context.data = this.data;
        context.buttons = [{ type: "submit", label: "Submit" }];
        return context;
    }

    async _onRender(options)
    {
        await super._onRender(options);
        this._addEventListeners();
    }

    _addEventListeners()
    {
        
    }

    updateMessage()
    {

    }

    showError()
    {
        
    }

    static errorPrefix = "CHARGEN.ERROR";

    error(key, data={})
    {
        return new Error(format(`${this.constructor.errorPrefix}.${key}`, data));
    }

    /**
     * @abstract
     */
    async validateStart() {}

    /**
     * @abstract
     */
    async validateSubmit() {}

    /**
     * @abstract
     */
    handleStageArgs(args)
    {

    }

    /**
     * @abstract
     */
    async getStageResults()
    {
        await this.validateSubmit();
    }
    
    static async submit(event, form, formData)
    {
        this.options.complete(this.options.id, await this.getStageResults(formData));
    }
}





