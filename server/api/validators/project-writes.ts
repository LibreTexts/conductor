import { withEndpointValidator } from "../../mcp/endpoint-metadata.js";
import { checkSchema, matchedData, type Schema } from "express-validator";
import type { Request, Response, NextFunction } from "express";

// These definitions drive BOTH endpoint validation and MCP JSON schemas.
export const createProjectInput: Schema = {
  title: { in: "body", exists: true, isString: true, isLength: { options: { min: 1 } } },
  visibility: { in: "body", exists: true, isString: true, isIn: { options: [["private", "public"]] } },
};
export const updateProjectTextInput: Schema = {
  projectID: { in: "body", exists: true, isString: true, isLength: { options: { min: 10, max: 10 } } },
  title: { in: "body", optional: true, isString: true, isLength: { options: { min: 1 } } },
  description: { in: "body", optional: true, isString: true },
  notes: { in: "body", optional: true, isString: true },
};
export const validateCreateProject = () => { const chains = checkSchema(createProjectInput); withEndpointValidator(chains[0], { expressSchema: createProjectInput }); return chains; };
export const validateUpdateProjectText = () => { const chains = checkSchema(updateProjectTextInput); withEndpointValidator(chains[0], { expressSchema: updateProjectTextInput }); return chains; };
export function keepValidatedProjectText(req: Request, res: Response, next: NextFunction) {
  // The narrow route cannot smuggle visibility, permissions, or unrelated fields to updateProject.
  if (Object.keys(req.body).some(key => !Object.hasOwn(updateProjectTextInput, key))) {
    return res.status(400).send({ err: true, errMsg: "Unsupported project text field." });
  }
  req.body = matchedData(req, { locations: ["body"] });
  if (!Object.keys(req.body).some(key => key !== "projectID")) {
    return res.status(400).send({ err: true, errMsg: "Provide a title, description, or notes to update." });
  }
  next();
}
