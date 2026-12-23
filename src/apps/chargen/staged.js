import { localize, format } from "../../util/utility";
const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

export class StagedCharacterCreation extends HandlebarsApplicationMixin(ApplicationV2)
{

    static DEFAULT_OPTIONS = 
        {
            tag: "form",
            classes : ["warhammer", "character-creation", "staged"],
            id: "character-creation",
            window : {
                title : "WH.CharacterCreation.Title",
                contentClasses : ["standard-form"],
                frame: false,
                positioned: false
            },
            position : {

            },
            actions : {
                startStage: this._onStartStage,
                resetStage: this._onResetStage,
                close: this._onClose
            },
            form: {
                handler: this.submit
            },
        };

    stages = {}; // {id: {app, dependsOn, title}}
    stageContext = {}; // {id: {completed: false, instance: null, dependsOn}
    stageOrder = [];
    stageResults = {};

    _activeStage = null;
    
    // static PARTS = {
    //     buttons : {template : ""},
    //     overview: { template: this.configTemplate },
    //     effects : { template : "modules/warhammer-lib/templates/apps/zone-effects.hbs" },
    //     footer : {
    //         template : "templates/generic/form-footer.hbs"
    //     }
    // };

    constructor(options)  
    {
        super(options);
        this.#setupStages();
    }

    /**
     * Open character creation (or bring the open window to the front), offering to resume unfinished progress
     */
    static async start()
    {
        let existing = foundry.applications.instances.get("character-creation");
        if (existing)
        {
            existing.bringToFront();
            return existing;
        }

        let app = new this();
        let saved = this.loadProgress();
        if (saved?.completed?.length)
        {
            let resume = await foundry.applications.api.DialogV2.confirm({
                window: {title: "WH.CharacterCreation.Resume.Title"},
                content: `<p>${localize("WH.CharacterCreation.Resume.Content")}</p>`
            });
            if (resume)
            {
                app.restoreProgress(saved);
            }
            else
            {
                this.clearProgress();
            }
        }
        return app.render({force: true});
    }

    static get storageKey()
    {
        return `${game.system.id}.${game.world.id}.character-creation`;
    }

    static loadProgress()
    {
        try
        {
            return JSON.parse(localStorage.getItem(this.storageKey));
        }
        catch(e)
        {
            return null;
        }
    }

    static clearProgress()
    {
        localStorage.removeItem(this.storageKey);
    }

    /**
     * Store the results of completed stages, so creation can be resumed if the window is closed
     */
    saveProgress()
    {
        let completed = this.stageOrder.filter(id => this.stageContext[id]?.completed);
        if (!completed.length)
        {
            return this.constructor.clearProgress();
        }
        // Stages not opened this session keep the data they were restored with
        let stageData = {};
        for (let id of completed)
        {
            let data = this.stages[id].instance?.serializeData?.() ?? this.stageContext[id].savedData;
            if (data)
            {
                stageData[id] = data;
            }
        }
        try
        {
            localStorage.setItem(this.constructor.storageKey, JSON.stringify({completed, stageResults: this.stageResults, stageData}));
        }
        catch(e)
        {
            console.warn("Could not save character creation progress", e);
        }
    }

    restoreProgress({completed = [], stageResults = {}, stageData = {}} = {})
    {
        // In stage order, so a stage is only restored if everything it depends on was
        for (let id of this.stageOrder.filter(id => completed.includes(id)))
        {
            let dependencies = this.stages[id]?.dependsOn || [];
            if (stageResults[id] && dependencies.every(dep => this.stageContext[dep]?.completed))
            {
                this.stageContext[id].completed = true;
                this.stageResults[id] = stageResults[id];
                this.stageContext[id].savedData = stageData?.[id];
            }
        }
    }

    /**
     * Call downstream stage setup as well as hook for any modifications done by modules
     */
    #setupStages()
    {
        this._setupStages();
        Hooks.call(`${game.system.id}:createCharacterCreationStages`, {app: this, stages: this.stages, stageContext: this.stageContext, stageOrder: this.stageOrder});
        for(let id in this.stages)
        {
            this.stageContext[id] = {
                completed: false,
                instance: null
            };
        }
    }

    addStage(id, cls, {dependsOn, order, title}={})
    {
        if (id && cls)
        {
            this.stages[id] = {app: cls, dependsOn, title};
            if (typeof order == "number")
            {
                this.stageOrder.splice(order, 0, id);
            }
            else
            {
                this.stageOrder.push(id);
            }
        }
    }

    /**
     * @abstract
     * Setup stage data
     * this.stages: applications and dependencies
     * this.stageContext: status of stage (if completed, app instance)
     * this.stageOrder: array denoting the displayed order of stages
     * this.stageResults: data from completion of the stage
     */
    _setupStages()
    {
    }

    /**
     * Renders a stage's app, provided the dependencies are completed
     * 
     * @param {String} id string key for what stage to start
     */
    startStage(id)
    {
        try 
        {
            let stage = this.stages[id];

            if (!stage)
            {
                throw Error("No stage defined with " + id);
            }
            if (stage.dependsOn.length)
            {
                let uncompletedDependencies = stage.dependsOn.filter(dependency => !this.stageContext[dependency].completed);
                if (uncompletedDependencies.length)
                {
                    let err = format("WH.CharacterCreation.Error.UncompletedDependencies", {stage: stage.title, dependencies: uncompletedDependencies.map(dependency => this.stages[dependency].title).join(", ")});
                    throw Error(err);
                }
            }

            this._activeStage = id;

            if (stage.instance)
            {
                stage.instance.render({force: true}).then(() => 
                {
                    this.render({force: true});
                });
            }
            else 
            {
                let args = this.getArgsForStage(id);
                stage.instance = stage.app.start({}, args, this.stageContext[id], {id, complete: this.completeStage.bind(this)});
                stage.instance.render({force: true}).then(() => 
                {
                    this.render({force: true});
                });
            }
        }
        catch(e)
        {
            ui.notifications.error(e);
            console.error(e.trace);
        }
    }

    /**
     * First stage (in display order) that isn't completed and whose dependencies are completed
     */
    get nextStage()
    {
        return this.stageOrder.find(id => 
            !this.stageContext[id]?.completed && 
            (this.stages[id]?.dependsOn || []).every(dep => this.stageContext[dep]?.completed));
    }

    getArgsForStage(stageId)
    {
        return null;
    }

    completeStage(id, result)
    {
        let changed = this.stageContext[id].completed && JSON.stringify(this.stageResults[id]) != JSON.stringify(result);
        this.stageContext[id].completed = true;
        this.stageResults[id] = result;
        if (changed)
        {
            this._resetDependents(id);
        }
        this.saveProgress();
        this._activeStage = null;
        this.render({force: true});
        // let nextStageIndex = Object.keys(this.stages).findIndex(i => i == id) + 1;
        // if (nextStageIndex < Object.keys(this.stages).length)
        // {
        //     this.startStage(Object.keys(this.stages)[nextStageIndex]);
        // }
    }

    /**
     * Clear every stage that (directly or indirectly) depends on the given stage, so it is restarted with fresh arguments
     */
    _resetDependents(id)
    {
        for (let _id of Object.keys(this.stages).filter(_id => _id != id))
        {
            if (this.stages[_id].dependsOn?.includes(id) && (this.stageContext[_id].completed || this.stages[_id].instance))
            {
                delete this.stageResults[_id];
                this.stageContext[_id].completed = false;
                this.stageContext[_id].data = {};
                delete this.stageContext[_id].savedData;
                this.stages[_id].instance = null;
                this._resetDependents(_id);
            }
        }
    }

    resetStage(id)
    {
        delete this.stageResults[id];
        // Remove this stage's results as well as any stage that depends on it
        for(let _id of Object.keys(this.stages).filter(_id => _id != id))
        {
            if (this.stages[_id].dependsOn.includes(id))
            {
                delete this.stageResults[_id];
            }
        }
        this.saveProgress();
        this.render({force: true});
    }
    
    async _preparePartContext(partId, context) 
    {
        context.partId = `${this.id}-${partId}`;

        let fn = this[`_prepare${partId.capitalize()}Context`]?.bind(this);
        if (typeof fn == "function")
        {
            fn(context);
        }

        return context;
    }

    async _prepareContext(options)
    {
        let context = await super._prepareContext(options);
        return context;
    }

    async _onRender(options)
    {
        await super._onRender(options);
        await this._renderStage();
    }

    async _onFirstRender(options)
    {
        super._onFirstRender(options);
        // A resumed creation opens on the overview (Next Stage continues), a new one on the first stage
        if (!Object.values(this.stageContext).some(c => c.completed))
        {
            this.startStage(Object.keys(this.stages)[0]);
        }
    }

    async _renderStage()
    {
        if (this._activeStage)
        {
            let instance = this.stages[this._activeStage]?.instance;
            if (instance?.element)
            {
                this.element.querySelector(".active-stage").appendChild(instance.element);
            }
        }
        else 
        {
            this.element.querySelector(".active-stage").appendChild(await this.getCharacterHTML());
        }
    }

    async getCharacterHTML()
    {
    }

    compileResults()
    {
        let compiled = {};
        let items = [];

        for (let result of Object.values(this.stageResults))
        {
            items = items.concat(result.items || []);
            let flattened = foundry.utils.flattenObject(result);
            for(let key in flattened)
            {
                if (key == "items") 
                {
                    continue;
                }
                if (compiled[key])
                {
                    if (typeof compiled[key] == "number")
                    {
                        compiled[key] += flattened[key];
                    }
                    else 
                    {
                        compiled[key] = flattened[key];
                    }
                }
                else 
                {
                    compiled[key] = flattened[key];
                }
            }
        }

        compiled = foundry.utils.expandObject(compiled);
        if (!compiled.name)
        {
            compiled.name = "New Character";
        }
        compiled.items = items;
        return compiled;
    }

    // Subclasses should define type and other system specific things
    compileCharacter()
    {
        return new Actor.implementation(foundry.utils.mergeObject(this.compileResults(), this.getSystemData()));
    }

    getSystemData()
    {
        return {};
    }

    static _onStartStage(ev, target)
    {
        this.startStage(target.dataset.stage);
    }
    
    static _onResetStage(ev, target)
    {
        this.resetStage(target.dataset.stage);
    }

    static _onClose(ev, target)
    {
        this.close();
    }

    /**
     * Foundry only has a closing animation for windows with a frame. Without one, the background disappears immediately
     * but the contents stay on screen until waiting for the animation times out.
     * @param {object} options Closing options
     * @returns {Promise<this>} The closed application
     */
    async close(options={})
    {
        return super.close({animate: false, ...options});
    }

    static async submit(ev, target, formData)
    {
        if (this._activeStage)
        {
            this.completeStage(this._activeStage, await this.stages[this._activeStage].instance.getStageResults(new foundry.applications.ux.FormDataExtended(this.stages[this._activeStage].instance.element)));
        }
        else if (this.nextStage)
        {
            this.startStage(this.nextStage);
        }
        else if (Object.keys(this.stages).every(id => this.stageContext[id]?.completed))
        {
            try
            {
                let actor = await this.createCharacter();
                if (actor)
                {
                    this.constructor.clearProgress();
                    actor.sheet?.render(true);
                    this.close();
                }
            }
            catch(e)
            {
                ui.notifications.error(e.message || e);
                console.error(e);
            }
        }
    }

    /**
     * Create the Actor from the compiled stage results. Subclasses can override to add system specific data.
     * @returns {Actor} The created Actor
     */
    async createCharacter()
    {
        return Actor.implementation.create(foundry.utils.mergeObject(this.compileResults(), this.getSystemData()));
    }
}