
export default class ClientConfigService {
    constructor() {}

    async getConfig() {
        return {
            env: process.env.CLIENT__ENV || process.env.NODE_ENV,
            main_commons_url: process.env.CLIENT__MAIN_COMMONS_URL || "",
            instructor_verification_url: process.env.CLIENT__INSTRUCTOR_VERIFICATION_URL || "",
            central_identity_base_url: process.env.CLIENT__CENTRAL_IDENTITY_BASE_URL || "",
            // Origin h5p-service serves embeds from, e.g. https://studio.libretexts.org.
            h5p_embed_origin: process.env.CLIENT__H5P_EMBED_ORIGIN || "",
            // Opens H5P authoring in the client. Off unless set, per environment.
            h5p_authoring_enabled: process.env.CLIENT__H5P_AUTHORING_ENABLED === "true",
            reference_manager_enabled: process.env.CLIENT__REFERENCE_MANAGER_ENABLED === "true",
            donate_url: process.env.CLIENT__DONATE_URL || "",
        };
    }
}
