"""Owner-scoped orchestration for the material-analysis-theory-method loop."""

from collections.abc import Callable
from uuid import UUID

from qunxue_api.application.research_analysis import ResearchAnalysisApplication
from qunxue_api.modules.research_cycle import (
    CycleArchiveBasis,
    CycleArchiveProfile,
    ResearchCycleRepository,
    ResearchCycleService,
    ResearchCycleSnapshot,
)
from qunxue_api.modules.research_intake import ResearchTaskNotFound, ResearchTaskRepository
from qunxue_api.modules.research_materials import (
    DeidentificationStatus,
    ProfessionalArchiveBasis,
    ProfessionalArchiveBasisReader,
    ResearchMaterialRepository,
)
from qunxue_api.modules.theory_matching import ConfirmedTheoryPlanSnapshot


class ResearchCycleApplication:
    def __init__(
        self,
        *,
        analysis: ResearchAnalysisApplication,
        materials: ResearchMaterialRepository,
        archive_basis: ProfessionalArchiveBasisReader,
        research_tasks: ResearchTaskRepository,
        get_theory_plan_for_task: Callable[[UUID], ConfirmedTheoryPlanSnapshot | None],
        snapshots: ResearchCycleRepository,
        commit: Callable[[], None] | None = None,
    ) -> None:
        self._analysis = analysis
        self._materials = materials
        self._archive_basis = archive_basis
        self._research_tasks = research_tasks
        self._get_theory_plan_for_task = get_theory_plan_for_task
        self._snapshots = snapshots
        self._commit = commit or (lambda: None)

    def current(self, *, user_id: UUID, task_id: UUID) -> ResearchCycleSnapshot:
        analysis = self._analysis.formal_handoff(user_id=user_id, task_id=task_id)
        materials = self._materials.list(
            user_id=user_id,
            task_id=task_id,
            include_deleted=False,
            limit=500,
            offset=0,
        )
        if self._research_tasks.get(task_id, user_id) is None:
            raise ResearchTaskNotFound(str(task_id))
        archive_basis = self._archive_basis.snapshot_basis(
            user_id=user_id,
            task_id=task_id,
        )
        value = self._snapshots.save(
            ResearchCycleService().project(
                analysis=analysis,
                theory_plan=self._get_theory_plan_for_task(task_id),
                materials=materials,
                archive_basis=_cycle_archive_basis(archive_basis),
            )
        )
        self._commit()
        return value

    def versions(self, *, user_id: UUID, task_id: UUID) -> tuple[ResearchCycleSnapshot, ...]:
        self._analysis.formal_handoff(user_id=user_id, task_id=task_id)
        return self._snapshots.list_versions(task_id)


def _cycle_archive_basis(archive: ProfessionalArchiveBasis) -> CycleArchiveBasis:
    return CycleArchiveBasis(
        profiles=tuple(
            CycleArchiveProfile(
                consent_scope=profile.consent_scope.value,
                sensitivity_level=profile.sensitivity.value,
                pending_deidentification=(
                    profile.deidentification_status is DeidentificationStatus.PENDING
                ),
            )
            for profile in archive.profiles
        ),
        case_material_coverage=tuple((case.name, len(case.material_ids)) for case in archive.cases),
        sampling_batches=tuple(batch.name for batch in archive.batches),
    )
