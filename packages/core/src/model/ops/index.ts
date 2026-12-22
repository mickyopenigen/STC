import type { ModelDoc, ModelOp } from '@stc/schema';
import type { OpFamily } from '../../doc/kind.js';
import { addAttribute } from './addAttribute.js';
import { addDiagram } from './addDiagram.js';
import { addImport } from './addImport.js';
import { addObject } from './addObject.js';
import { addRelationship } from './addRelationship.js';
import { addVvl } from './addVvl.js';
import { addVvlValue } from './addVvlValue.js';
import { assignVvl } from './assignVvl.js';
import { deprecateVvlValue } from './deprecateVvlValue.js';
import { moveAttribute } from './moveAttribute.js';
import { moveVvlValue } from './moveVvlValue.js';
import { removeAttribute } from './removeAttribute.js';
import { removeDiagram } from './removeDiagram.js';
import { removeImport } from './removeImport.js';
import { removeObject } from './removeObject.js';
import { removeRelationship } from './removeRelationship.js';
import { removeVvl } from './removeVvl.js';
import { removeVvlValue } from './removeVvlValue.js';
import { setLayers } from './setLayers.js';
import { setLayout } from './setLayout.js';
import { setPhysicalization } from './setPhysicalization.js';
import { updateAttribute } from './updateAttribute.js';
import { updateDiagram } from './updateDiagram.js';
import { updateObject } from './updateObject.js';
import { updateRelationship } from './updateRelationship.js';
import { updateSettings } from './updateSettings.js';
import { updateVvl } from './updateVvl.js';
import { updateVvlValue } from './updateVvlValue.js';
import { guardPhysical } from './util.js';

export const modelOps: OpFamily<ModelDoc, ModelOp> = guardPhysical({
  addObject,
  updateObject,
  removeObject,
  addAttribute,
  updateAttribute,
  removeAttribute,
  moveAttribute,
  addRelationship,
  updateRelationship,
  removeRelationship,
  addVvl,
  updateVvl,
  removeVvl,
  addVvlValue,
  updateVvlValue,
  moveVvlValue,
  deprecateVvlValue,
  removeVvlValue,
  assignVvl,
  setPhysicalization,
  setLayers,
  setLayout,
  addDiagram,
  updateDiagram,
  removeDiagram,
  addImport,
  removeImport,
  updateSettings,
});
